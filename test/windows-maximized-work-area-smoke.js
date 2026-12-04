'use strict';

const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual, promisify } = require('node:util');
const { app, BrowserWindow, screen } = require('electron');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-maximized-work-area-'));
const helper = path.join(temporary, 'screen-helper.exe');
const exec = promisify(execFile);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
app.on('window-all-closed', () => {});

async function probe(win, action = 'geometry') {
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE().toString();
  const { stdout } = await exec(helper, [action, String(process.pid), hwnd], {
    encoding: 'utf8', windowsHide: true, timeout: 5000
  });
  return JSON.parse(stdout);
}

async function waitForWorkArea(win, expected, label) {
  const deadline = Date.now() + 2000;
  let state;
  do {
    state = await probe(win);
    if (isDeepStrictEqual(state.window, expected)) return;
    await pause(30);
  } while (Date.now() < deadline);
  assert.deepEqual(state.window, expected, label);
}

async function verifyDisplay(display) {
  const area = display.workArea;
  const win = new BrowserWindow({
    x: area.x + Math.floor(area.width / 4), y: area.y + Math.floor(area.height / 4),
    width: Math.floor(area.width / 2), height: Math.floor(area.height / 2),
    minWidth: 1, minHeight: 1, show: false, focusable: false, skipTaskbar: true,
    frame: false, titleBarStyle: 'hidden', titleBarOverlay: { height: 29 }
  });
  try {
    win.showInactive();
    const { window: initial, monitor: { workArea } } = await probe(win);
    assert.equal(screen.getDisplayMatching(win.getBounds()).id, display.id);
    win.maximize();
    await waitForWorkArea(win, workArea, 'initial maximized bounds');
    const normal = win.getNormalBounds();
    let unmaximizeCount = 0;
    win.on('unmaximize', () => { ++unmaximizeCount; });
    await pause(100); // Drain the initial maximize before deliberately disturbing it.

    for (const action of ['displayChanged', 'workAreaChanged']) {
      const max = win.getBounds();
      win.setBounds({ ...max, width: Math.floor(max.width * 0.75), height: Math.floor(max.height * 0.75) });
      await pause(100);
      const stale = await probe(win);
      assert.ok(win.isMaximized(), 'the test must leave the native maximize flag set');
      assert.ok(stale.window.width < stale.monitor.workArea.width
        && stale.window.height < stale.monitor.workArea.height, 'the test must leave the HWND undersized');
      await probe(win, action);
      await waitForWorkArea(win, workArea, action);
      assert.ok(win.isMaximized(), `${action} must not restore the window`);
      assert.equal(unmaximizeCount, 0, `${action} must not toggle maximize to repair geometry`);
      assert.deepEqual(win.getNormalBounds(), normal, `${action} must preserve normal placement`);
    }

    win.unmaximize();
    assert.deepEqual((await probe(win)).window, initial, 'restore must return to the original bounds');
    await probe(win, 'displayChanged');
    await probe(win, 'workAreaChanged');
    await pause(100);
    assert.deepEqual((await probe(win)).window, initial, 'display notifications must leave a normal window alone');

    win.setFullScreen(true);
    const fullscreen = await probe(win);
    assert.deepEqual(fullscreen.window, fullscreen.monitor.bounds);
    await probe(win, 'workAreaChanged');
    await pause(100);
    assert.ok(win.isFullScreen());
    assert.deepEqual((await probe(win)).window, fullscreen.window, 'work area changes must not shrink fullscreen');
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', `/out:${helper}`, path.join(__dirname, 'windows-pointer-screen-coordinates-helper.cs')],
    { stdio: 'inherit', timeout: 30000, windowsHide: true });
  const displays = screen.getAllDisplays();
  for (const display of displays) await verifyDisplay(display);
  console.log(`PASS: maximized work area, normal placement and fullscreen on ${displays.length} Windows display(s)`);
}).then(() => finish(), finish);

function finish(error) {
  if (error) console.error(error.stack || error);
  fs.rmSync(temporary, { recursive: true, force: true });
  app.exit(error ? 1 : 0);
}
