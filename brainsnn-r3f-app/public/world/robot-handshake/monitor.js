import { scenarios } from "./handshake.js";

// Re-evaluate the same encounter under a new challenge and retain a short session history.
export function createRecheckMonitor(root) {
  const history = [];
  const panel = document.createElement('details');
  panel.className = 'recheck';
  panel.innerHTML = `<summary>Continuous recheck</summary><div class="recheck-body"><p>Issue a fresh challenge every 3 seconds. Change the encounter while it runs to see when the pair loses its pass.</p><button type="button" aria-pressed="false">Start rechecking</button><ol aria-label="Eight most recent checks"></ol></div>`;
  const button = panel.querySelector('button');
  const list = panel.querySelector('ol');
  let interval = null;
  let runCount = 0;
  function stop() {
    window.clearInterval(interval);
    interval = null;
    button.textContent = 'Start rechecking';
    button.setAttribute('aria-pressed', 'false');
  }
  root.addEventListener('handshake-result', event => {
    const {outcome, scenario} = event.detail;
    runCount++;
    history.unshift({runCount, outcome, scenario});
    if (history.length > 8) history.pop();
    const updated = history.map(row => {
      const item = document.createElement('li');
      const name = scenarios.find(s => s.id === row.scenario).label;
      const result = document.createElement('b');
      result.textContent = row.outcome;
      result.dataset.state = row.outcome.toLowerCase();
      item.append(document.createTextNode('Run ' + row.runCount + ' · ' + name), result);
      return item;
    });
    list.replaceChildren(...updated);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  return function attach(run) {
    root.append(panel);
    button.addEventListener('click', () => {
      if (interval !== null) { stop(); return; }
      run();
      interval = window.setInterval(run, 3000);
      button.textContent = 'Stop rechecking';
      button.setAttribute('aria-pressed', 'true');
    });
  };
}
