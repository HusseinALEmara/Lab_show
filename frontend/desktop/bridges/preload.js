// The safe bridge between a page and the app: the only functions a page may call
// (window.electronAPI). Pages run sandboxed, with no access to Node or the file system.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getHostInfo: () => ipcRenderer.invoke('host-info'),
    // Trust one device's own TLS certificate on its direct address, only if its fingerprint is
    // the one in the link (see desktop/main.js, certificate pinning).
    pinCertificate: (host, fingerprint) => ipcRenderer.invoke('cert:pin', { host, fingerprint }),
    // Screen capture without a pop-up: the user's own click in this window arms one capture
    // (armCapture); the window reports whether it is capturing, which shows or hides the
    // "your screen is being broadcast" bar; the bar's stop button reaches onCaptureStop.
    armCapture: () => ipcRenderer.invoke('capture:arm'),
    setCaptureActive: (active) => ipcRenderer.send('capture:active', Boolean(active)),
    onCaptureStop: (callback) => ipcRenderer.on('capture:stop', () => callback()),
    // The local links made on this network (title, device, kind, link), for the join page.
    listLocalLinks: () => ipcRenderer.invoke('links:list-local'),
    directoryLinks: () => ipcRenderer.invoke('links:directory'),
    findGlobalHost: (code, username, relayUrl) =>
        ipcRenderer.invoke('find-global-host', { code, username, relayUrl }),
    setFullScreen: (flag) => ipcRenderer.send('window:fullscreen', flag),
    setWindowSizeMode: (mode) => ipcRenderer.send('window:size-mode', mode),
    showWindow: () => ipcRenderer.send('window:show'),
    setOutgoingState: (state) => ipcRenderer.send('outgoing:state', state),
    setStudentControlEnabled: (enabled) => ipcRenderer.send('outgoing:control', enabled),
    applyControlKey: (key) => ipcRenderer.invoke('control:key', key),
    canStartOutgoing: () => ipcRenderer.invoke('outgoing:can-start'),
    openRoom: (params) => ipcRenderer.invoke('room:open', params),
    presentOnDisplay: () => ipcRenderer.invoke('display:present'),
    restoreDisplay: () => ipcRenderer.invoke('display:restore'),
    getSettings: () => ipcRenderer.invoke('settings:get'),
    setSettings: (changes) => ipcRenderer.invoke('settings:set', changes),
    // Broadcast keys: this device's own (public halves only), the ones others gave, saved
    // global links, and sealing a join request to a typed key.
    myKeys: () => ipcRenderer.invoke('keys:mine'),
    generateKey: (name) => ipcRenderer.invoke('keys:generate', { name }),
    renameMyKey: (id, name) => ipcRenderer.invoke('keys:rename-mine', { id, name }),
    removeMyKey: (id) => ipcRenderer.invoke('keys:remove-mine', { id }),
    savedKeys: () => ipcRenderer.invoke('keys:saved'),
    saveKey: (name, key) => ipcRenderer.invoke('keys:save', { name, key }),
    removeSavedKey: (id) => ipcRenderer.invoke('keys:remove-saved', { id }),
    savedLinks: () => ipcRenderer.invoke('links:saved'),
    saveLink: (title, link) => ipcRenderer.invoke('links:save', { title, link }),
    removeSavedLink: (id) => ipcRenderer.invoke('links:remove', { id }),
    sealJoin: (key, token) => ipcRenderer.invoke('keys:seal', { key, token }),
    // "Ask me first": a join request shown in the side notice, and the owner's answer.
    showJoinRequest: (request) => ipcRenderer.send('approval:show', request),
    removeJoinRequest: (requestId) => ipcRenderer.send('approval:gone', requestId),
    onJoinDecision: (callback) => ipcRenderer.on('approval:decision', (_event, decision) => callback(decision)),
    // The floating toolbar: the microphone's state goes to it; its microphone click and its
    // pause come back here.
    setMicState: (state) => ipcRenderer.send('toolbar:mic-state', state),
    onToolbarAction: (callback) => ipcRenderer.on('toolbar:action', (_event, action) => callback(action)),
    onCapturePause: (callback) => ipcRenderer.on('capture:pause', (_event, paused) => callback(paused === true)),
    onRoomOwnerState: (callback) => ipcRenderer.on('room:owner-state', (_event, state) => callback(state)),

    onTrayStopBroadcast: (callback) => ipcRenderer.on('tray:stop-broadcast', () => callback()),
    onTrayTogglePause: (callback) => ipcRenderer.on('tray:toggle-pause', () => callback()),
    onTrayToggleControl: (callback) => ipcRenderer.on('tray:toggle-control', () => callback()),
    onFloatingClosed: (callback) => ipcRenderer.on('floating:closed', () => callback())
});
