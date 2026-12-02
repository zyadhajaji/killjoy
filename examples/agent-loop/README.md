# Agent loop example

A small Node program that plays the part of a trading agent. It connects to `killjoy-mcp` over
stdio with the official MCP SDK client and runs this loop against a fake broker:

1. propose an order
2. `killjoy_check_trade`
3. `allowed`: "place" it, then `killjoy_record_open`
4. close it at a random result, then `killjoy_record_close`
5. `blocked` or `needs_human`: print the reasons and stop. It does not retry with tweaked numbers.

No real orders are sent. The broker is a few lines in the file.

## Run it

1. Seal some rules (the human step). The example rulebook has trading hours of 08:00 to 16:30 on
   weekdays, so write a copy that covers the current time, or remove `trading_hours`:

   ```bash
   cd mcp && npm install && cd ..
   node mcp/src/index.js rules example > rules.json
   # edit rules.json: delete the "trading_hours" block, or set it to cover now
   node mcp/src/index.js rules set rules.json
   ```

   Rules for an agent run can also come from [`../rulebooks`](../rulebooks).

2. Run the agent:

   ```bash
   cd examples/agent-loop
   npm install
   npm start
   ```

   It starts `../../mcp/src/index.js` for you. Set `KILLJOY_MCP_PATH` to use a server somewhere
   else.

Set `KILLJOY_HOME` to a scratch folder (for both `rules set` and the run) if you do not want the
example to write into `~/.killjoy`.

The loop ends when KILLJOY blocks an order (trade count, loss limit, losses in a row, and so on),
when a human is needed, or after `MAX_ORDERS` attempts (default 15).

Other guards can end a run earlier. With the example rules, `max_orders_per_minute` (a brake
against runaway loops) will stop this fast-firing demo after two or three orders. Set it to `0`
in your `rules.json` to watch the loop run until the trade limit.
