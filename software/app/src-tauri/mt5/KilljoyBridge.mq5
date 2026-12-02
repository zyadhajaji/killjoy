//+------------------------------------------------------------------+
//| KilljoyBridge.mq5                                                |
//| The MT5 side of KILLJOY:                                         |
//|  1. reports today's trades, P&L, closed trades and rule          |
//|     violations to the local KILLJOY agent                        |
//|  2. obeys the agent's lock state                                 |
//|  3. enforces the TRADE RULES of the sealed rulebook on every     |
//|     order and position                                           |
//| It never opens a new position on its own initiative.             |
//| NOT COMPILED OR TESTED YET - see SOFTWARE.md section 11.9.       |
//|                                                                  |
//| Install: copy to MQL5\Experts, compile, attach to ONE chart per  |
//| terminal, enable Algo Trading. It reads the whole account, so    |
//| trades placed from the phone or another chart count too.         |
//|                                                                  |
//| Transport                                                        |
//|  FILE (default, zero setup): Common\Files                        |
//|    writes killjoy_mt5_<login>.json, reads killjoy_lock.json      |
//|  HTTP (optional): POST <InpAgentUrl>/v1/report                   |
//|    needs the URL added in Tools > Options > Expert Advisors >    |
//|    "Allow WebRequest for listed URL"                             |
//|                                                                  |
//| Answer from the agent (compact JSON, keys sorted, no spaces):    |
//|  lock:  "locked" "close_positions" "reasons" "day_reset_min" "ts"|
//|  rules: "rb" hash, "sym" "EURUSD,XAUUSD" (empty = any symbol),   |
//|         "risk_pct" "risk_amt" "max_lots" "sl_req" "sl_grace"     |
//|         "min_rr" "max_pos" "no_add" "cd_min" "news_b" "news_a"   |
//|         "ac" "symbol,no_sl" (rules with auto-close opted in),    |
//|         "week_dow" (0 = Sunday)                                  |
//|                                                                  |
//| LOCKED (normal whenever no session is armed on the device)       |
//|  close_positions=true  -> flatten everything, delete pendings    |
//|  close_positions=false -> existing positions stay and can be     |
//|    closed by hand; anything opened AFTER the lock is closed,     |
//|    new pending orders are deleted                                |
//|                                                                  |
//| TRADE RULES - what happens to a rule-breaking order              |
//|  pending order                 -> cancelled                      |
//|  position younger than 5 s     -> closed (this is how an EA      |
//|                                   "blocks": MT5 cannot reject an  |
//|                                   order before it is sent)        |
//|  volume added within 5 s       -> the added volume is closed     |
//|  anything older                -> closed ONLY if the user opted  |
//|                                   in to auto-close for that rule; |
//|                                   otherwise logged and reported   |
//|  Every violation is reported to the agent with its rule id:      |
//|  symbol risk lots no_sl rr max_pos add_loser cooldown news       |
//|                                                                  |
//| TICKER: streams bid/ask for the agent's watchlist ("wl", up to 6 |
//|  symbols) about twice a second, plus the next high-impact news  |
//|  event for their currencies: killjoy_px_<login>.json and/or     |
//|  POST /v1/quotes. The agent forwards them to the user's own     |
//|  device over USB and drops them while locked.                   |
//|                                                                  |
//| SAFETY: this EA never blocks, delays or reverses a close or a    |
//| reduction. It only acts on new risk.                             |
//+------------------------------------------------------------------+
#property copyright "KILLJOY"
#property version   "0.30"
#property description "KILLJOY bridge: reports trades and P&L, enforces the lock and the rulebook's trade rules."

#include <Trade\Trade.mqh>

input group "Connection"
input bool   InpUseFile            = true;                    // File bridge (Common\Files)
input bool   InpUseHttp            = false;                   // HTTP bridge (URL must be whitelisted)
input string InpAgentUrl           = "http://127.0.0.1:47600"; // Agent URL
input string InpToken              = "change-me";             // Bridge token (from killjoy.toml)
input int    InpReportSec          = 2;                       // Report interval, seconds

input group "Enforcement"
input bool   InpCloseOnLock        = true;   // Obey the agent's "flatten" order
input bool   InpBlockNewWhileLocked= true;   // Close anything opened while locked
input bool   InpFailClosed         = true;   // Agent unreachable = block new entries
input int    InpAgentTimeoutSec    = 30;     // Agent considered gone after, seconds
input int    InpDeviationPoints    = 50;     // Max slippage when closing, points

#define KJ_NEW_ENTRY_SEC   5      // "brand-new entry" window
#define KJ_VIOL_KEPT       12     // violations repeated in every report
#define KJ_CLOSED_KEPT     25     // closed trades repeated in every report
#define KJ_NEWS_REFRESH    600    // seconds between calendar reloads per currency
#define KJ_TOLERANCE       1.02   // 2 % slack on risk / R:R (spread, rounding)

struct KilljoyStats
  {
   int               opened;        // entries today
   int               closed;        // distinct positions closed today
   double            realized;      // profit + swap + commission + fee of today's deals
   double            weekRealized;  // same, since the start of the trading week
   int               consecLosses;  // current losing streak of closing deals
  };

struct KilljoyViolation
  {
   long              seq;
   string            rule;
   ulong             ticket;
   string            symbol;
   string            action;
   long              ts;
  };

struct KilljoyClosed
  {
   ulong             id;
   string            symbol;
   double            lots;
   double            pnl;
   long              t;
   double            risk;   // money at risk at entry (first SL seen), 0 = unknown
   string            tag;    // order comment of the entry = setup tag
   string            side;   // "buy" | "sell" (from the entry deal; "" if it was before today)
   double            entry;  // entry and exit price, last SL / TP on the closing deal
   double            exit;
   double            sl;
   double            tp;
  };

CTrade   g_trade;

// --- lock state
bool     g_locked        = false;
bool     g_closeAll      = false;
datetime g_lockSince     = 0;   // server time when the lock was first seen
datetime g_agentLostAt   = 0;   // server time when the agent went silent
datetime g_lastAgentOk   = 0;   // local time of the last fresh answer
int      g_dayResetMin   = 0;   // minutes after LOCAL midnight; the agent overrides this
string   g_reasons       = "";
int      g_tick          = 0;
bool     g_warnedUrl     = false;
datetime g_lastActionLog = 0;

// --- trade rules (from the sealed rulebook, via the agent)
string   g_rb            = "";  // rulebook hash; "" = no rulebook received yet
string   g_symbols       = "";  // ",EURUSD,XAUUSD," or "" = any
double   g_riskPct       = 0;
double   g_riskAmt       = 0;
double   g_maxLots       = 0;
bool     g_slReq         = false;
int      g_slGrace       = 30;
double   g_minRR         = 0;
int      g_maxPos        = 0;
bool     g_noAdd         = false;
int      g_cdMin         = 0;
int      g_newsBefore    = 0;
int      g_newsAfter     = 0;
string   g_autoClose     = "";  // ",symbol,no_sl," rule ids with auto-close opted in
int      g_weekDow       = 1;

// --- rule bookkeeping
KilljoyViolation g_viol[];      // most recent violations, oldest first
KilljoyClosed    g_closed[];    // positions closed today
string   g_flags[];             // "ticket|rule" already reported
ulong    g_doomed[];            // positions we decided to close; retried until gone
ulong    g_knownTicket[];       // open positions seen on the previous scan ...
double   g_knownVolume[];       // ... and their volume, to spot added volume
datetime g_lastLossClose = 0;   // server time of today's most recent losing close
double   g_weekCache     = 0;
datetime g_weekCacheAt   = 0;
string   g_newsCur[];           // currencies with a loaded calendar
datetime g_newsLoadedAt[];
string   g_newsEvCur[];         // high-impact events: currency ...
datetime g_newsEvTime[];        // ... and time (trade server time)
string   g_note          = "";  // last rule message for the chart comment
ulong    g_riskTicket[];        // initial risk per position, for the R multiple ...
double   g_riskMoney[];         // ... taken from the first stop loss we see on it

// --- ticker
string   g_watch[];             // watchlist from the agent, max 6 symbols
string   g_watchRaw      = "";
string   g_newsCurNext   = "";  // next high-impact event for the watchlist currencies
string   g_newsNameNext  = "";
long     g_newsAtNext    = 0;   // unix, UTC
datetime g_newsNextAt    = 0;   // when it was last looked up (local time)

//+------------------------------------------------------------------+
int OnInit()
  {
   g_trade.SetDeviationInPoints(InpDeviationPoints);
   g_trade.SetAsyncMode(false);
   g_lastAgentOk = TimeLocal();   // startup grace before fail-closed kicks in
   EventSetMillisecondTimer(500);   // 2 Hz: quotes every tick, everything else once a second
   Sync();
   Enforce();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

void OnTimer()
  {
   g_tick++;
   StreamQuotes();
   if(g_tick % 2 != 0)
      return;
   if((g_tick / 2) % MathMax(1, InpReportSec) == 0)
      Sync();
   Enforce();
  }

// Every order, deal and SL/TP change lands here: check at once, do not wait for the timer.
void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest &request,
                        const MqlTradeResult &result)
  {
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD)
     {
      Sync();      // the agent sees trade N within milliseconds
      Enforce();
     }
   else
      if(trans.type == TRADE_TRANSACTION_ORDER_ADD || trans.type == TRADE_TRANSACTION_ORDER_UPDATE ||
         trans.type == TRADE_TRANSACTION_POSITION)
         Enforce();
  }

//+------------------------------------------------------------------+
//| Small helpers                                                    |
//+------------------------------------------------------------------+
long ServerMinusGmt()
  {
   long off = (long)TimeTradeServer() - (long)TimeGMT();
   return (long)MathRound((double)off / 900.0) * 900;   // time zones come in 15 min steps
  }

bool ContainsU(const ulong &arr[], const ulong value)
  {
   for(int i = ArraySize(arr) - 1; i >= 0; i--)
      if(arr[i] == value)
         return true;
   return false;
  }

void PushU(ulong &arr[], const ulong value)
  {
   int n = ArraySize(arr);
   ArrayResize(arr, n + 1);
   arr[n] = value;
  }

bool InList(const string list, const string item)
  {
   return StringFind(list, "," + item + ",") >= 0;
  }

bool IsHedging()
  {
   return (ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE) == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING;
  }

string JsonEscape(string v)
  {
   StringReplace(v, "\\", "\\\\");
   StringReplace(v, "\"", "\\\"");
   return v;
  }

//+------------------------------------------------------------------+
//| Day and week boundaries. The agent owns the reset time (local PC |
//| clock); convert to broker server time for HistorySelect.         |
//+------------------------------------------------------------------+
datetime DayStartLocal()
  {
   datetime nowLocal = TimeLocal();
   MqlDateTime dt;
   TimeToStruct(nowLocal, dt);
   dt.hour = 0;
   dt.min  = 0;
   dt.sec  = 0;
   datetime startLocal = StructToTime(dt) + g_dayResetMin * 60;
   if(startLocal > nowLocal)
      startLocal -= 86400;
   return startLocal;
  }

long ServerMinusLocal()
  {
   long off = (long)TimeTradeServer() - (long)TimeLocal();
   return (long)MathRound((double)off / 900.0) * 900;
  }

datetime DayStartServer()
  {
   return (datetime)((long)DayStartLocal() + ServerMinusLocal());
  }

datetime WeekStartServer()
  {
   datetime dayStart = DayStartLocal();
   MqlDateTime dt;
   TimeToStruct(dayStart, dt);
   int back = (dt.day_of_week - g_weekDow + 7) % 7;
   return (datetime)((long)dayStart - back * 86400 + ServerMinusLocal());
  }

double DealNet(const ulong deal)
  {
   return HistoryDealGetDouble(deal, DEAL_PROFIT)
          + HistoryDealGetDouble(deal, DEAL_SWAP)
          + HistoryDealGetDouble(deal, DEAL_COMMISSION)
          + HistoryDealGetDouble(deal, DEAL_FEE);
  }

bool IsTradeDeal(const ulong deal)
  {
   long type = HistoryDealGetInteger(deal, DEAL_TYPE);
   return (type == DEAL_TYPE_BUY || type == DEAL_TYPE_SELL);   // skip deposits, credits, corrections
  }

// Week-to-date realized P&L. Cached: it needs its own HistorySelect.
double WeekRealized()
  {
   if(g_weekCacheAt != 0 && TimeLocal() - g_weekCacheAt < 30)
      return g_weekCache;
   double sum = 0.0;
   if(HistorySelect(WeekStartServer(), TimeTradeServer() + 86400))
     {
      int total = HistoryDealsTotal();
      for(int i = 0; i < total; i++)
        {
         ulong deal = HistoryDealGetTicket(i);
         if(deal != 0 && IsTradeDeal(deal))
            sum += DealNet(deal);
        }
     }
   g_weekCache   = sum;
   g_weekCacheAt = TimeLocal();
   return sum;
  }

// Money at risk when the position was first seen with a stop (0 = never seen with one).
double InitialRisk(const ulong ticket)
  {
   for(int i = ArraySize(g_riskTicket) - 1; i >= 0; i--)
      if(g_riskTicket[i] == ticket)
         return g_riskMoney[i];
   return 0.0;
  }

void RememberRisk(const ulong ticket, const double money)
  {
   if(money <= 0.0 || InitialRisk(ticket) > 0.0)
      return;
   int n = ArraySize(g_riskTicket);
   if(n >= 500)   // bounded; a reset only costs the R multiple of trades still open
     {
      ArrayResize(g_riskTicket, 0);
      ArrayResize(g_riskMoney, 0);
      n = 0;
     }
   ArrayResize(g_riskTicket, n + 1);
   ArrayResize(g_riskMoney, n + 1);
   g_riskTicket[n] = ticket;
   g_riskMoney[n] = money;
  }

bool ComputeStats(KilljoyStats &s)
  {
   s.opened = 0;
   s.closed = 0;
   s.realized = 0.0;
   s.consecLosses = 0;
   s.weekRealized = WeekRealized();          // selects the week ...

   if(!HistorySelect(DayStartServer(), TimeTradeServer() + 86400))   // ... then re-select the day
      return false;

   long toGmt = ServerMinusGmt();
   ArrayResize(g_closed, 0);
   g_lastLossClose = 0;

   // Per position: everything that happened to it today.
   ulong  ids[];
   double pnl[];
   double lots[];
   string syms[];
   long   lastOut[];
   bool   hasOut[];
   string tags[];
   string sides[];
   double entryPx[], exitPx[], slPx[], tpPx[];

   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      if(deal == 0 || !IsTradeDeal(deal))
         continue;

      double net = DealNet(deal);
      s.realized += net;

      ulong pid = (ulong)HistoryDealGetInteger(deal, DEAL_POSITION_ID);
      int k = -1;
      for(int j = ArraySize(ids) - 1; j >= 0; j--)
         if(ids[j] == pid)
           {
            k = j;
            break;
           }
      if(k < 0)
        {
         k = ArraySize(ids);
         ArrayResize(ids, k + 1);
         ArrayResize(pnl, k + 1);
         ArrayResize(lots, k + 1);
         ArrayResize(syms, k + 1);
         ArrayResize(lastOut, k + 1);
         ArrayResize(hasOut, k + 1);
         ArrayResize(tags, k + 1);
         ArrayResize(sides, k + 1);
         ArrayResize(entryPx, k + 1);
         ArrayResize(exitPx, k + 1);
         ArrayResize(slPx, k + 1);
         ArrayResize(tpPx, k + 1);
         tags[k] = "";
         sides[k] = "";
         entryPx[k] = 0.0;
         exitPx[k] = 0.0;
         slPx[k] = 0.0;
         tpPx[k] = 0.0;
         ids[k] = pid;
         pnl[k] = 0.0;
         lots[k] = 0.0;
         syms[k] = HistoryDealGetString(deal, DEAL_SYMBOL);
         lastOut[k] = 0;
         hasOut[k] = false;
        }
      pnl[k] += net;

      long entry = HistoryDealGetInteger(deal, DEAL_ENTRY);
      // Every entry counts as a trade taken, including scaling in and reversals.
      if(entry == DEAL_ENTRY_IN || entry == DEAL_ENTRY_INOUT)
        {
         s.opened++;
         if(tags[k] == "")
            tags[k] = StringSubstr(HistoryDealGetString(deal, DEAL_COMMENT), 0, 24);   // setup tag
         if(sides[k] == "")
           {
            sides[k] = (HistoryDealGetInteger(deal, DEAL_TYPE) == DEAL_TYPE_BUY ? "buy" : "sell");
            entryPx[k] = HistoryDealGetDouble(deal, DEAL_PRICE);
           }
        }
      if(entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_INOUT || entry == DEAL_ENTRY_OUT_BY)
        {
         datetime when = (datetime)HistoryDealGetInteger(deal, DEAL_TIME);
         if(!hasOut[k])
           {
            hasOut[k] = true;
            s.closed++;   // partial closes of one position count once
           }
         lots[k] += HistoryDealGetDouble(deal, DEAL_VOLUME);
         exitPx[k] = HistoryDealGetDouble(deal, DEAL_PRICE);
         slPx[k] = HistoryDealGetDouble(deal, DEAL_SL);
         tpPx[k] = HistoryDealGetDouble(deal, DEAL_TP);
         lastOut[k] = (long)when - toGmt;
         if(net < 0.0)
           {
            s.consecLosses++;
            if(when > g_lastLossClose)
               g_lastLossClose = when;   // starts the cooldown-after-loss clock
           }
         else
            if(net > 0.0)
               s.consecLosses = 0;
        }
     }

   // Trades that are finished (closed today and no longer open) go to the tracker.
   int first = 0;
   int finished = 0;
   for(int k = 0; k < ArraySize(ids); k++)
      if(hasOut[k] && !PositionSelectByTicket(ids[k]))
         finished++;
   first = MathMax(0, finished - KJ_CLOSED_KEPT);
   int seen = 0;
   for(int k = 0; k < ArraySize(ids); k++)
     {
      if(!hasOut[k] || PositionSelectByTicket(ids[k]))
         continue;
      if(seen++ < first)
         continue;
      int n = ArraySize(g_closed);
      ArrayResize(g_closed, n + 1);
      g_closed[n].id = ids[k];
      g_closed[n].symbol = syms[k];
      g_closed[n].lots = lots[k];
      g_closed[n].pnl = pnl[k];
      g_closed[n].t = lastOut[k];
      g_closed[n].risk = InitialRisk(ids[k]);
      g_closed[n].tag = tags[k];
      g_closed[n].side = sides[k];
      g_closed[n].entry = entryPx[k];
      g_closed[n].exit = exitPx[k];
      g_closed[n].sl = slPx[k];
      g_closed[n].tp = tpPx[k];
     }
   return true;
  }

string BuildReport(const KilljoyStats &s)
  {
   double balance  = AccountInfoDouble(ACCOUNT_BALANCE);
   bool   algoOk   = (bool)TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && (bool)MQLInfoInteger(MQL_TRADE_ALLOWED);
   string json = "{";
   json += "\"source\":\"mt5\"";
   json += ",\"token\":\"" + JsonEscape(InpToken) + "\"";
   json += ",\"account\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\"";
   json += ",\"server\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\"";
   json += ",\"currency\":\"" + JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)) + "\"";
   json += ",\"trades_opened\":" + IntegerToString(s.opened);
   json += ",\"trades_closed\":" + IntegerToString(s.closed);
   json += ",\"realized_pnl\":" + DoubleToString(s.realized, 2);
   json += ",\"week_realized_pnl\":" + DoubleToString(s.weekRealized, 2);
   json += ",\"floating_pnl\":" + DoubleToString(AccountInfoDouble(ACCOUNT_PROFIT), 2);
   json += ",\"open_positions\":" + IntegerToString(PositionsTotal());
   json += ",\"balance\":" + DoubleToString(balance, 2);
   json += ",\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2);
   // Approximation: ignores deposits/withdrawals made today.
   json += ",\"day_start_balance\":" + DoubleToString(balance - s.realized, 2);
   json += ",\"consecutive_losses\":" + IntegerToString(s.consecLosses);
   json += ",\"algo_enabled\":" + (algoOk ? "true" : "false");
   json += ",\"rb\":\"" + g_rb + "\"";

   // Recent violations and today's closed trades are repeated in every report; the agent
   // de-duplicates by seq / position id, so a lost report loses nothing.
   json += ",\"viol\":[";
   for(int i = 0; i < ArraySize(g_viol); i++)
     {
      if(i > 0)
         json += ",";
      json += "{\"seq\":" + IntegerToString(g_viol[i].seq);
      json += ",\"rule\":\"" + g_viol[i].rule + "\"";
      json += ",\"ticket\":" + IntegerToString((long)g_viol[i].ticket);
      json += ",\"symbol\":\"" + JsonEscape(g_viol[i].symbol) + "\"";
      json += ",\"action\":\"" + g_viol[i].action + "\"";
      json += ",\"ts\":" + IntegerToString(g_viol[i].ts) + "}";
     }
   json += "],\"closed\":[";
   for(int i = 0; i < ArraySize(g_closed); i++)
     {
      if(i > 0)
         json += ",";
      json += "{\"id\":" + IntegerToString((long)g_closed[i].id);
      json += ",\"sym\":\"" + JsonEscape(g_closed[i].symbol) + "\"";
      json += ",\"lots\":" + DoubleToString(g_closed[i].lots, 2);
      json += ",\"pnl\":" + DoubleToString(g_closed[i].pnl, 2);
      json += ",\"risk\":" + DoubleToString(g_closed[i].risk, 2);
      json += ",\"tag\":\"" + JsonEscape(g_closed[i].tag) + "\"";
      json += ",\"side\":\"" + g_closed[i].side + "\"";
      json += ",\"entry\":" + DoubleToString(g_closed[i].entry, 5);
      json += ",\"exit\":" + DoubleToString(g_closed[i].exit, 5);
      json += ",\"sl\":" + DoubleToString(g_closed[i].sl, 5);
      json += ",\"tp\":" + DoubleToString(g_closed[i].tp, 5);
      json += ",\"t\":" + IntegerToString(g_closed[i].t) + "}";
     }
   json += "]";
   json += ",\"ts\":" + IntegerToString((long)TimeGMT());
   json += "}";
   return json;
  }

//+------------------------------------------------------------------+
//| Minimal JSON readers. The agent emits compact JSON, so           |
//| "key":value has no spaces.                                       |
//+------------------------------------------------------------------+
int JsonFind(const string json, const string key)
  {
   string pat = "\"" + key + "\":";
   int p = StringFind(json, pat);
   return (p < 0 ? -1 : p + StringLen(pat));
  }

bool JsonBool(const string json, const string key)
  {
   int p = JsonFind(json, key);
   return (p >= 0 && StringSubstr(json, p, 4) == "true");
  }

string JsonNumberText(const string json, const string key)
  {
   int p = JsonFind(json, key);
   if(p < 0)
      return "";
   string rest = StringSubstr(json, p, 32);
   string num = "";
   for(int i = 0; i < StringLen(rest); i++)
     {
      ushort c = StringGetCharacter(rest, i);
      if((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' || c == '+' || (c == '-'))
         num += ShortToString(c);
      else
         break;
     }
   return num;
  }

long JsonInt(const string json, const string key, const long fallback)
  {
   string num = JsonNumberText(json, key);
   if(num == "" || num == "-")
      return fallback;
   return (long)StringToDouble(num);
  }

double JsonDouble(const string json, const string key, const double fallback)
  {
   string num = JsonNumberText(json, key);
   if(num == "" || num == "-")
      return fallback;
   return StringToDouble(num);
  }

// A string value without escapes (hash, comma lists of ids / symbols).
string JsonStr(const string json, const string key)
  {
   int p = JsonFind(json, key);
   if(p < 0 || StringGetCharacter(json, p) != '"')
      return "";
   int end = StringFind(json, "\"", p + 1);
   if(end < 0)
      return "";
   return StringSubstr(json, p + 1, end - p - 1);
  }

string JsonArrayRaw(const string json, const string key)
  {
   int p = JsonFind(json, key);
   if(p < 0 || StringGetCharacter(json, p) != '[')
      return "";
   int end = StringFind(json, "]", p);
   if(end < 0)
      return "";
   return StringSubstr(json, p + 1, end - p - 1);
  }

//+------------------------------------------------------------------+
//| Transports                                                       |
//+------------------------------------------------------------------+
void WriteStatusFile(const string json)
  {
   string name = "killjoy_mt5_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".json";
   string tmp  = name + ".tmp";
   int h = FileOpen(tmp, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE)
      return;
   FileWriteString(h, json);
   FileClose(h);
   // Write-then-rename so the agent never reads half a file.
   FileMove(tmp, FILE_COMMON, name, FILE_COMMON | FILE_REWRITE);
  }

// True only when the lock file exists AND was written in the last InpAgentTimeoutSec.
bool ReadLockFile(string &out)
  {
   int h = FileOpen("killjoy_lock.json",
                    FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE,
                    0, CP_UTF8);
   if(h == INVALID_HANDLE)
      return false;
   out = "";
   while(!FileIsEnding(h))
      out += FileReadString(h);
   FileClose(h);

   long ts = JsonInt(out, "ts", 0);
   if(ts <= 0)
      return false;   // torn read; next second will do
   long age = (long)TimeGMT() - ts;
   return (age >= -5 && age <= InpAgentTimeoutSec);
  }

bool PostReport(const string json, string &out)
  {
   char   data[];
   char   result[];
   string resultHeaders;
   int n = StringToCharArray(json, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(n > 0)
      ArrayResize(data, n - 1);   // drop the terminating zero

   ResetLastError();
   int code = WebRequest("POST", InpAgentUrl + "/v1/report", "Content-Type: application/json\r\n",
                         1000, data, result, resultHeaders);
   if(code == -1)
     {
      if(GetLastError() == 4014 && !g_warnedUrl)
        {
         g_warnedUrl = true;
         Print("KILLJOY: add ", InpAgentUrl, " under Tools > Options > Expert Advisors > Allow WebRequest, or use the file bridge.");
        }
      return false;
     }
   if(code != 200)
      return false;
   out = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return true;
  }

void ApplyAgentState(const string json)
  {
   bool locked = JsonBool(json, "locked");
   if(locked && !g_locked)
     {
      g_lockSince = TimeTradeServer();
      Print("KILLJOY: LOCKED ", JsonArrayRaw(json, "reasons"));
     }
   if(!locked && g_locked)
      Print("KILLJOY: unlocked");
   g_locked   = locked;
   g_closeAll = JsonBool(json, "close_positions");
   g_reasons  = JsonArrayRaw(json, "reasons");

   long reset = JsonInt(json, "day_reset_min", -1);
   if(reset >= 0 && reset < 1440)
      g_dayResetMin = (int)reset;

   // Ticker watchlist (not a rule; independent of the rulebook).
   string wl = JsonStr(json, "wl");
   if(wl != g_watchRaw)
     {
      g_watchRaw = wl;
      int count = StringSplit(wl, ',', g_watch);
      if(count < 0 || wl == "")
         ArrayResize(g_watch, 0);
      if(ArraySize(g_watch) > 6)
         ArrayResize(g_watch, 6);
      for(int i = 0; i < ArraySize(g_watch); i++)
         SymbolSelect(g_watch[i], true);   // must be in Market Watch to have ticks
      g_newsNextAt = 0;
     }

   // Trade rules. No "rb" key = the agent has no sealed rulebook (and is locked anyway):
   // keep whatever we had rather than silently dropping the rules.
   string rb = JsonStr(json, "rb");
   if(rb == "")
      return;
   if(rb != g_rb)
      Print("KILLJOY: rulebook ", rb, " in force");
   g_rb = rb;
   string sym = JsonStr(json, "sym");
   StringToUpper(sym);
   g_symbols    = (sym == "" ? "" : "," + sym + ",");
   g_riskPct    = JsonDouble(json, "risk_pct", 0);
   g_riskAmt    = JsonDouble(json, "risk_amt", 0);
   g_maxLots    = JsonDouble(json, "max_lots", 0);
   g_slReq      = JsonBool(json, "sl_req");
   g_slGrace    = (int)JsonInt(json, "sl_grace", 30);
   g_minRR      = JsonDouble(json, "min_rr", 0);
   g_maxPos     = (int)JsonInt(json, "max_pos", 0);
   g_noAdd      = JsonBool(json, "no_add");
   g_cdMin      = (int)JsonInt(json, "cd_min", 0);
   g_newsBefore = (int)JsonInt(json, "news_b", 0);
   g_newsAfter  = (int)JsonInt(json, "news_a", 0);
   g_autoClose  = "," + JsonStr(json, "ac") + ",";
   int dow      = (int)JsonInt(json, "week_dow", 1);
   if(dow != g_weekDow)
     {
      g_weekDow = dow;
      g_weekCacheAt = 0;
     }
  }

void Sync()
  {
   KilljoyStats s;
   if(!ComputeStats(s))
      return;
   string report = BuildReport(s);
   string answer = "";
   bool   ok = false;

   if(InpUseFile)
     {
      WriteStatusFile(report);
      if(ReadLockFile(answer))
         ok = true;
     }
   if(InpUseHttp)
     {
      string httpAnswer = "";
      if(PostReport(report, httpAnswer))
        {
         answer = httpAnswer;
         ok = true;
        }
     }
   if(ok)
     {
      ApplyAgentState(answer);
      g_lastAgentOk = TimeLocal();
     }
  }

//+------------------------------------------------------------------+
//| Ticker: watchlist quotes + next high-impact event                |
//+------------------------------------------------------------------+
// Earliest high-impact calendar event in the next 3 days for the watchlist currencies.
// Looked up every 5 minutes; the calendar is in trade-server time.
void RefreshNextNews()
  {
   if(g_newsNextAt != 0 && TimeLocal() - g_newsNextAt < 300)
      return;
   g_newsNextAt = TimeLocal();
   g_newsCurNext = "";
   g_newsNameNext = "";
   g_newsAtNext = 0;

   datetime now = TimeTradeServer();
   datetime best = 0;
   string done = ",";
   for(int w = 0; w < ArraySize(g_watch); w++)
     {
      string cur[2];
      cur[0] = SymbolInfoString(g_watch[w], SYMBOL_CURRENCY_BASE);
      cur[1] = SymbolInfoString(g_watch[w], SYMBOL_CURRENCY_PROFIT);
      for(int c = 0; c < 2; c++)
        {
         if(cur[c] == "" || StringFind(done, "," + cur[c] + ",") >= 0)
            continue;
         done += cur[c] + ",";
         MqlCalendarValue values[];
         int got = CalendarValueHistory(values, now, now + 3 * 86400, NULL, cur[c]);
         for(int i = 0; i < got; i++)
           {
            if(values[i].time < now || (best != 0 && values[i].time >= best))
               continue;
            MqlCalendarEvent ev;
            if(!CalendarEventById(values[i].event_id, ev) || ev.importance != CALENDAR_IMPORTANCE_HIGH)
               continue;
            best = values[i].time;
            g_newsCurNext = cur[c];
            g_newsNameNext = StringSubstr(ev.name, 0, 24);
           }
        }
     }
   if(best != 0)
      g_newsAtNext = (long)best - ServerMinusGmt();
  }

void StreamQuotes()
  {
   int n = ArraySize(g_watch);
   if(n == 0)
      return;
   RefreshNextNews();

   string json = "{\"token\":\"" + JsonEscape(InpToken) + "\",\"q\":[";
   int sent = 0;
   for(int i = 0; i < n; i++)
     {
      MqlTick tick;
      if(!SymbolInfoTick(g_watch[i], tick) || tick.bid <= 0.0)
         continue;   // unknown symbol or no price yet
      int digits = (int)SymbolInfoInteger(g_watch[i], SYMBOL_DIGITS);
      if(sent > 0)
         json += ",";
      json += "{\"s\":\"" + JsonEscape(g_watch[i]) + "\"";
      json += ",\"b\":" + DoubleToString(tick.bid, digits);
      json += ",\"a\":" + DoubleToString(tick.ask, digits);
      json += ",\"d\":" + IntegerToString(digits);
      json += ",\"c\":" + DoubleToString(SymbolInfoDouble(g_watch[i], SYMBOL_PRICE_CHANGE), 2) + "}";
      sent++;
     }
   json += "]";
   if(g_newsAtNext > 0)
     {
      json += ",\"news\":{\"cur\":\"" + g_newsCurNext + "\",\"at\":" + IntegerToString(g_newsAtNext);
      json += ",\"name\":\"" + JsonEscape(g_newsNameNext) + "\"}";
     }
   json += "}";

   if(InpUseFile)
     {
      string name = "killjoy_px_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".json";
      string tmp  = name + ".tmp";
      int h = FileOpen(tmp, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
      if(h != INVALID_HANDLE)
        {
         FileWriteString(h, json);
         FileClose(h);
         FileMove(tmp, FILE_COMMON, name, FILE_COMMON | FILE_REWRITE);
        }
     }
   else
      if(InpUseHttp)
        {
         // Only when the file bridge is off: WebRequest blocks the EA while it waits.
         char   data[];
         char   result[];
         string resultHeaders;
         int len = StringToCharArray(json, data, 0, WHOLE_ARRAY, CP_UTF8);
         if(len > 0)
            ArrayResize(data, len - 1);
         WebRequest("POST", InpAgentUrl + "/v1/quotes", "Content-Type: application/json\r\n", 300, data, result, resultHeaders);
        }
  }

//+------------------------------------------------------------------+
//| Lock enforcement                                                 |
//| openedAfter = 0  -> close everything                             |
//| openedAfter > 0  -> only positions/orders created at or after it |
//+------------------------------------------------------------------+
void Flatten(const datetime openedAfter)
  {
   bool acted = false;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);   // also selects the position
      if(ticket == 0)
         continue;
      if(openedAfter > 0 && (datetime)PositionGetInteger(POSITION_TIME) < openedAfter)
         continue;
      g_trade.PositionClose(ticket, InpDeviationPoints);
      acted = true;
     }
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong ticket = OrderGetTicket(i);      // also selects the order
      if(ticket == 0)
         continue;
      if(openedAfter > 0 && (datetime)OrderGetInteger(ORDER_TIME_SETUP) < openedAfter)
         continue;
      g_trade.OrderDelete(ticket);
      acted = true;
     }
   // Closing can fail (market closed, Algo Trading off); it is retried every second.
   if(acted && TimeLocal() - g_lastActionLog >= 10)
     {
      g_lastActionLog = TimeLocal();
      Print("KILLJOY: ", (openedAfter == 0 ? "flattening account" : "closing entries made while locked"),
            " (last result: ", g_trade.ResultRetcodeDescription(), ")");
     }
  }

//+------------------------------------------------------------------+
//| Trade rules                                                      |
//+------------------------------------------------------------------+
long NextSeq()
  {
   // Terminal global variable: survives EA reloads and terminal restarts, so the agent's
   // de-duplication by seq keeps working.
   string name = "KILLJOY_seq_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   double v = GlobalVariableCheck(name) ? GlobalVariableGet(name) : 0.0;
   v += 1.0;
   GlobalVariableSet(name, v);
   return (long)v;
  }

// Record a violation once per (ticket, rule). Returns true the first time.
bool Report(const string rule, const ulong ticket, const string symbol, const string action, const string extraKey = "")
  {
   string flag = IntegerToString((long)ticket) + "|" + rule + "|" + extraKey;
   for(int i = ArraySize(g_flags) - 1; i >= 0; i--)
      if(g_flags[i] == flag)
         return false;
   int f = ArraySize(g_flags);
   if(f >= 400)                       // bounded; a reset can at worst repeat one report
     {
      ArrayResize(g_flags, 0);
      f = 0;
     }
   ArrayResize(g_flags, f + 1);
   g_flags[f] = flag;

   int n = ArraySize(g_viol);
   if(n >= KJ_VIOL_KEPT)
     {
      // Drop the oldest. Shifted by hand: the struct holds strings.
      for(int i = 1; i < n; i++)
         g_viol[i - 1] = g_viol[i];
      n--;
     }
   else
      ArrayResize(g_viol, n + 1);
   g_viol[n].seq = NextSeq();
   g_viol[n].rule = rule;
   g_viol[n].ticket = ticket;
   g_viol[n].symbol = symbol;
   g_viol[n].action = action;
   g_viol[n].ts = (long)TimeGMT();

   g_note = "Rule broken: " + rule + " on " + symbol + " (" + action + ")";
   Print("KILLJOY: RULE VIOLATION ", rule, " ", symbol, " #", ticket, " -> ", action);
   return true;
  }

// Money at risk if the stop is hit, in account currency. <0 = cannot be computed.
double RiskMoney(const bool isBuy, const string symbol, const double volume, const double openPx, const double sl)
  {
   if(sl <= 0.0 || volume <= 0.0)
      return -1.0;
   double profit = 0.0;
   if(!OrderCalcProfit(isBuy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, symbol, volume, openPx, sl, profit))
      return -1.0;
   return (profit < 0.0 ? -profit : 0.0);   // a stop in profit risks nothing
  }

double RiskLimit()
  {
   double limit = 0.0;
   if(g_riskAmt > 0.0)
      limit = g_riskAmt;
   if(g_riskPct > 0.0)
     {
      double byPct = AccountInfoDouble(ACCOUNT_BALANCE) * g_riskPct / 100.0;
      if(limit == 0.0 || byPct < limit)
         limit = byPct;
     }
   return limit;   // 0 = rule off
  }

//--- news blackout: MQL5 economic calendar, high-impact events only ---------------------------
void EnsureNews(const string currency)
  {
   if(currency == "")
      return;
   datetime now = TimeTradeServer();
   int slot = -1;
   for(int i = 0; i < ArraySize(g_newsCur); i++)
      if(g_newsCur[i] == currency)
        {
         slot = i;
         break;
        }
   if(slot >= 0 && now - g_newsLoadedAt[slot] < KJ_NEWS_REFRESH)
      return;
   if(slot < 0)
     {
      slot = ArraySize(g_newsCur);
      ArrayResize(g_newsCur, slot + 1);
      ArrayResize(g_newsLoadedAt, slot + 1);
      g_newsCur[slot] = currency;
     }
   g_newsLoadedAt[slot] = now;

   // Drop this currency's old events, then load yesterday..tomorrow (calendar = server time).
   int keep = 0;
   for(int i = 0; i < ArraySize(g_newsEvCur); i++)
      if(g_newsEvCur[i] != currency)
        {
         g_newsEvCur[keep] = g_newsEvCur[i];
         g_newsEvTime[keep] = g_newsEvTime[i];
         keep++;
        }
   ArrayResize(g_newsEvCur, keep);
   ArrayResize(g_newsEvTime, keep);
   MqlCalendarValue values[];
   ResetLastError();
   int got = CalendarValueHistory(values, now - 86400, now + 86400, NULL, currency);
   if(got <= 0)
      return;   // calendar not available (tester, no connection): the rule cannot fire
   for(int i = 0; i < got; i++)
     {
      MqlCalendarEvent ev;
      if(!CalendarEventById(values[i].event_id, ev))
         continue;
      if(ev.importance != CALENDAR_IMPORTANCE_HIGH)
         continue;
      int n = ArraySize(g_newsEvCur);
      ArrayResize(g_newsEvCur, n + 1);
      ArrayResize(g_newsEvTime, n + 1);
      g_newsEvCur[n] = currency;
      g_newsEvTime[n] = values[i].time;
     }
  }

// Was `when` inside a blackout for one of the symbol's currencies?
bool InNewsBlackout(const string symbol, const datetime when)
  {
   if(g_newsBefore <= 0 && g_newsAfter <= 0)
      return false;
   string cur[3];
   cur[0] = SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE);
   cur[1] = SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT);
   cur[2] = SymbolInfoString(symbol, SYMBOL_CURRENCY_MARGIN);
   for(int c = 0; c < 3; c++)
     {
      EnsureNews(cur[c]);
      for(int i = 0; i < ArraySize(g_newsEvCur); i++)
        {
         if(g_newsEvCur[i] != cur[c])
            continue;
         datetime ev = g_newsEvTime[i];
         if(when >= ev - g_newsBefore * 60 && when <= ev + g_newsAfter * 60)
            return true;
        }
     }
   return false;
  }

// Close `volume` of a position (all of it when volume >= its size). This only ever reduces risk.
void ReducePosition(const ulong ticket, const double volume)
  {
   if(!PositionSelectByTicket(ticket))
      return;
   double total = PositionGetDouble(POSITION_VOLUME);
   string symbol = PositionGetString(POSITION_SYMBOL);
   bool isBuy = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
   if(volume >= total - 0.0000001)
     {
      g_trade.PositionClose(ticket, InpDeviationPoints);
      return;
     }
   if(IsHedging())
      g_trade.PositionClosePartial(ticket, volume, InpDeviationPoints);
   else
     {
      // Netting account: an opposite market order for the added volume takes it back off.
      if(isBuy)
         g_trade.Sell(volume, symbol);
      else
         g_trade.Buy(volume, symbol);
     }
  }

// Decide what happens to a rule-breaking position and report it.
//   fresh (younger than 5 s) or auto-close opted in for this rule -> close
//   otherwise                                                      -> log only
void Punish(const string rule, const ulong ticket, const string symbol, const bool fresh)
  {
   bool doClose = fresh || InList(g_autoClose, rule);
   if(Report(rule, ticket, symbol, doClose ? "closed" : "logged") && doClose && !ContainsU(g_doomed, ticket))
      PushU(g_doomed, ticket);
  }

double KnownVolume(const ulong ticket)
  {
   for(int i = ArraySize(g_knownTicket) - 1; i >= 0; i--)
      if(g_knownTicket[i] == ticket)
         return g_knownVolume[i];
   return -1.0;
  }

void CheckPositions()
  {
   datetime now = TimeTradeServer();
   int total = PositionsTotal();

   // Snapshot first: selecting another position inside the loop would change the context.
   ulong    tk[];
   string   sym[];
   bool     buy[];
   double   vol[], openPx[], sl[], tp[], profit[];
   datetime opened[];
   ArrayResize(tk, total);
   ArrayResize(sym, total);
   ArrayResize(buy, total);
   ArrayResize(vol, total);
   ArrayResize(openPx, total);
   ArrayResize(sl, total);
   ArrayResize(tp, total);
   ArrayResize(profit, total);
   ArrayResize(opened, total);
   int n = 0;
   for(int i = 0; i < total; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0)
         continue;
      tk[n]     = ticket;
      sym[n]    = PositionGetString(POSITION_SYMBOL);
      buy[n]    = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
      vol[n]    = PositionGetDouble(POSITION_VOLUME);
      openPx[n] = PositionGetDouble(POSITION_PRICE_OPEN);
      sl[n]     = PositionGetDouble(POSITION_SL);
      tp[n]     = PositionGetDouble(POSITION_TP);
      profit[n] = PositionGetDouble(POSITION_PROFIT);
      opened[n] = (datetime)PositionGetInteger(POSITION_TIME);
      n++;
     }

   double riskLimit = RiskLimit();
   string slWarning = "";

   for(int i = 0; i < n; i++)
     {
      bool   fresh = (now - opened[i] <= KJ_NEW_ENTRY_SEC);
      string upper = sym[i];
      StringToUpper(upper);

      // Volume added to an existing position (netting accounts, or a platform that merges).
      double before = KnownVolume(tk[i]);
      double added  = (before > 0.0 && vol[i] > before + 0.0000001) ? vol[i] - before : 0.0;
      if(added > 0.0)
        {
         bool breaks = false;
         string rule = "";
         if(g_noAdd && profit[i] < 0.0)
           {
            breaks = true;
            rule = "add_loser";
           }
         else
            if(g_maxLots > 0.0 && vol[i] > g_maxLots + 0.0000001)
              {
               breaks = true;
               rule = "lots";
              }
            else
               if(g_cdMin > 0 && g_lastLossClose > 0 && now < g_lastLossClose + g_cdMin * 60)
                 {
                  breaks = true;
                  rule = "cooldown";
                 }
               else
                  if(InNewsBlackout(sym[i], now))
                    {
                     breaks = true;
                     rule = "news";
                    }
         // One report per add: the key carries the new size so a later add reports again.
         if(breaks && Report(rule, tk[i], sym[i], "reduced", DoubleToString(vol[i], 2)))
            ReducePosition(tk[i], added);
        }

      // Tracker: initial risk for the R multiple, from the first stop loss seen.
      if(sl[i] > 0.0)
         RememberRisk(tk[i], RiskMoney(buy[i], sym[i], vol[i], openPx[i], sl[i]));

      // 1. allowed symbols
      if(g_symbols != "" && !InList(g_symbols, upper))
         Punish("symbol", tk[i], sym[i], fresh);

      // 2. max lot size
      if(g_maxLots > 0.0 && vol[i] > g_maxLots + 0.0000001 && added == 0.0)
         Punish("lots", tk[i], sym[i], fresh);

      // 3. stop loss required (grace period), 4. max risk from SL distance and lot size
      if(sl[i] <= 0.0)
        {
         if(g_slReq)
           {
            long left = g_slGrace - (long)(now - opened[i]);
            if(left > 0)
               slWarning += sym[i] + ": add a stop loss, " + IntegerToString(left) + " s left\n";
            else
               Punish("no_sl", tk[i], sym[i], fresh);   // older than 5 s by now unless grace < 5
           }
        }
      else
         if(riskLimit > 0.0)
           {
            double risk = RiskMoney(buy[i], sym[i], vol[i], openPx[i], sl[i]);
            if(risk > riskLimit * KJ_TOLERANCE)
               Punish("risk", tk[i], sym[i], fresh);
           }

      // 5. minimum reward:risk, only when both SL and TP are set
      if(g_minRR > 0.0 && sl[i] > 0.0 && tp[i] > 0.0)
        {
         double riskDist = MathAbs(openPx[i] - sl[i]);
         double rewardDist = MathAbs(tp[i] - openPx[i]);
         if(riskDist > 0.0 && rewardDist / riskDist * KJ_TOLERANCE < g_minRR)
            Punish("rr", tk[i], sym[i], fresh);
        }

      // 6. max open positions: the newest ones beyond the limit break the rule
      if(g_maxPos > 0)
        {
         int older = 0;
         for(int j = 0; j < n; j++)
            if(j != i && (opened[j] < opened[i] || (opened[j] == opened[i] && tk[j] < tk[i])))
               older++;
         if(older >= g_maxPos)
            Punish("max_pos", tk[i], sym[i], fresh);
        }

      // 7. no adding to a loser (hedging accounts: a new position next to a losing one, same
      //    symbol and direction). Only judged at the moment of entry.
      if(g_noAdd && fresh)
        {
         for(int j = 0; j < n; j++)
            if(j != i && sym[j] == sym[i] && buy[j] == buy[i] && opened[j] < opened[i] && profit[j] < 0.0)
              {
               Punish("add_loser", tk[i], sym[i], true);
               break;
              }
        }

      // 8. cooldown after a loss: opened within X minutes of today's last losing close
      if(g_cdMin > 0 && g_lastLossClose > 0 &&
         opened[i] >= g_lastLossClose && opened[i] < g_lastLossClose + g_cdMin * 60)
         Punish("cooldown", tk[i], sym[i], fresh);

      // 9. news blackout: opened X minutes before / after a high-impact event for its currencies
      if(InNewsBlackout(sym[i], opened[i]))
         Punish("news", tk[i], sym[i], fresh);
     }

   // Remember sizes for the next scan.
   ArrayResize(g_knownTicket, n);
   ArrayResize(g_knownVolume, n);
   for(int i = 0; i < n; i++)
     {
      g_knownTicket[i] = tk[i];
      g_knownVolume[i] = vol[i];
     }

   // Carry out the closes we decided on; retried every scan until the position is gone.
   for(int i = ArraySize(g_doomed) - 1; i >= 0; i--)
     {
      if(PositionSelectByTicket(g_doomed[i]))
         g_trade.PositionClose(g_doomed[i], InpDeviationPoints);
      else
         ArrayRemove(g_doomed, i, 1);
     }

   if(slWarning != "")
      g_note = slWarning;
  }

// Pending orders that break a rule are cancelled: nothing is at risk yet, so this is the
// default for every rule. Entry-time rules (cooldown, news, max positions) are judged when
// the order fills.
void CheckPendingOrders()
  {
   datetime now = TimeTradeServer();
   double riskLimit = RiskLimit();
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0)
         continue;
      string symbol = OrderGetString(ORDER_SYMBOL);
      string upper = symbol;
      StringToUpper(upper);
      ENUM_ORDER_TYPE type = (ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      bool isBuy = (type == ORDER_TYPE_BUY_LIMIT || type == ORDER_TYPE_BUY_STOP || type == ORDER_TYPE_BUY_STOP_LIMIT);
      double volume = OrderGetDouble(ORDER_VOLUME_CURRENT);
      double price = OrderGetDouble(ORDER_PRICE_OPEN);
      double sl = OrderGetDouble(ORDER_SL);
      double tp = OrderGetDouble(ORDER_TP);
      datetime placed = (datetime)OrderGetInteger(ORDER_TIME_SETUP);

      string rule = "";
      if(g_symbols != "" && !InList(g_symbols, upper))
         rule = "symbol";
      else
         if(g_maxLots > 0.0 && volume > g_maxLots + 0.0000001)
            rule = "lots";
         else
            if(g_slReq && sl <= 0.0 && now - placed >= g_slGrace)
               rule = "no_sl";
            else
               if(riskLimit > 0.0 && sl > 0.0 && RiskMoney(isBuy, symbol, volume, price, sl) > riskLimit * KJ_TOLERANCE)
                  rule = "risk";
               else
                  if(g_minRR > 0.0 && sl > 0.0 && tp > 0.0 && MathAbs(price - sl) > 0.0 &&
                     MathAbs(tp - price) / MathAbs(price - sl) * KJ_TOLERANCE < g_minRR)
                     rule = "rr";
      if(rule == "")
         continue;
      Report(rule, ticket, symbol, "cancelled");
      g_trade.OrderDelete(ticket);   // retried on the next scan if it fails
     }
  }

void Enforce()
  {
   bool agentAlive = (TimeLocal() - g_lastAgentOk) <= InpAgentTimeoutSec;

   if(g_locked)
     {
      g_agentLostAt = 0;
      if(g_closeAll && InpCloseOnLock)
         Flatten(0);
      else
         if(InpBlockNewWhileLocked)
            Flatten(g_lockSince);
      Comment("KILLJOY: LOCKED  ", g_reasons,
              (g_closeAll ? "\nFlattening." : "\nNew entries are closed immediately. You can still close open positions."));
      return;
     }

   if(!agentAlive && InpFailClosed)
     {
      // Never flatten because of a missing agent; only refuse new risk.
      if(g_agentLostAt == 0)
         g_agentLostAt = TimeTradeServer();
      Flatten(g_agentLostAt);
      Comment("KILLJOY: desktop agent not reachable. New entries are blocked until it is back.");
      return;
     }
   g_agentLostAt = 0;

   // Unlocked and in session: the rulebook's trade rules apply to every order and position.
   if(g_rb != "")
     {
      CheckPendingOrders();
      CheckPositions();
     }
   Comment("KILLJOY: armed", (g_rb == "" ? "" : "  rulebook " + g_rb), (g_note == "" ? "" : "\n" + g_note));
  }
//+------------------------------------------------------------------+
