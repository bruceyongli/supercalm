// capture-pane terminates every row, including the last one. Replaying that
// last delimiter scrolls a full screen up before the next positioned redraw.
// Keep real blank rows, reset the scrolling region and leave scrollback intact.
export function terminalSnapshot(capture, alternate) {
  if (!capture) return '';
  const screen = alternate ? '\x1b[?1049h' : '\x1b[?1049l';
  const rows = capture.replace(/\r?\n$/, '').replace(/\r?\n/g, '\r\n');
  return screen + '\x1b[0m\x1b[r\x1b[H\x1b[2J' + rows;
}
