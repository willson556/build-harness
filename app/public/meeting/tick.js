// A steady tick for the meeting panel's screen watcher. Timers in a worker are not slowed down the way a background tab's
// timers are (Chrome throttles those to once a minute), and he is usually looking at the call, not at build.
setInterval(() => postMessage(0), 2000);
