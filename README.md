# Trade Review

An offline-first trade journal for iPhone and iPad (installable web app).

- Import fills from TradingView Paper Trading (Order History CSV), TradeZero, Cobra Trading / DAS, or any broker CSV (columns are matched automatically and can be adjusted).
- On import, choose between replacing the account's trades (a full export, like TradingView's) and adding only the new ones (a broker's monthly CSV). Replacing keeps the pattern, stop and notes of every trade that is in the file, says what will be deleted, and can be undone right after.
- Fills are combined into round-trip trades (scale-ins, partial exits, flips).
- Tag each trade with a pattern, stop and target; stats per pattern and overall: win rate, avg $ P/L, planned R:R, realized R, profit factor.
- Equity curve, daily P/L calendar.
- Desk opens on the current week, day by day; two columns on a tablet. Each pattern keeps one color on every screen.
- Playbook: each pattern shows your past trades and the potential trades you did not take (added by hand, one by one). Potential trades feed the replay and the simulator and never count in the P/L or the statistics.
- Flip through the charts of a pattern, one full day at a time, to train your eye: use the arrows, or swipe above the chart. Past trades are marked at the entry and exit; on a potential trade you tap the bar where the pattern forms. The marks can be hidden. The long / short tool and the indicators work there too; positions drawn there are never saved.
- Laptop and wide tablet (1100px and up): menu on the left, and the Journal shows the list and the selected trade side by side.
- Weekly recap: a shareable image of the week (win rate, R, best pattern, discipline), as an Instagram post or story, with an option to hide dollar amounts.
- Chart of the trade day with bar replay (1/2/5-min bars from Alpaca's free market data API, cached for offline), plus a link to the ticker on TradingView.
- Pre-market (amber) and after-hours (blue) are shaded and named on every chart, in light and dark. The "Ext. hours" button hides them.
- Full-screen chart: the chart takes the whole screen, with one floating bar (replay, tools, exit) that fades when idle. The tools button shows the timeframes, indicators and options around the chart; the simulator opens with them. On a computer the browser hides too; on iPhone and iPad, open the app from the home screen to have no browser bars. On a keyboard, in or out of full screen: Space plays or pauses, the arrows step one bar; Esc exits full screen.
- Charts move like on TradingView: drag in every direction, stretch the price or time axis, zoom with the wheel or a pinch. "Auto" fits the prices again.
- Data lives on the device (IndexedDB) and works offline. Optional cloud sync between devices through your own free Firebase project: see SYNC-SETUP.md. Backup/restore via a JSON file.

## Hosting
Any static HTTPS host works (GitHub Pages, Netlify, Cloudflare Pages). No build step: upload this folder as is.
Bump `VERSION` in `sw.js` when releasing changes so installed apps pick them up.

Charting: TradingView Lightweight Charts (Apache-2.0), vendored in `vendor/`.
