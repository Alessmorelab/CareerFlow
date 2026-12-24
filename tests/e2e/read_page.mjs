// Open a page in the Chrome behind a debug port, wait for a text, print what a reader sees.
// usage: node read_page.mjs <debug port> <url> <text to wait for>
const [port, url, text] = process.argv.slice(2);
const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
const waiting = new Map();
const problems = [];
let id = 0;
const send = (method, params = {}) => new Promise((resolve) => {
  waiting.set(++id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) waiting.get(message.id)?.(message.result);
  if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description);
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push(message.params.entry.text);
};
await new Promise((resolve) => { socket.onopen = resolve; });
await send('Runtime.enable');
await send('Log.enable');
await send('Page.navigate', { url });
let seen = '';
for (let attempt = 0; attempt < 60 && !seen.includes(text); attempt += 1) {
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  seen = (await send('Runtime.evaluate', { expression: 'document.body?.innerText || ""' }))?.result?.value || '';
}
await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`);
console.log(JSON.stringify({ seen, problems }));
process.exit(0);
