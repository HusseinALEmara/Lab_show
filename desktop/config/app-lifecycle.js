// When the app quits: closing the window quits it, and the installer may ask a running
// copy to quit before an update (--quit-for-update).
const INSTALLER_SHUTDOWN_ARGUMENT = '--quit-for-update';

function isInstallerShutdownRequest(argv) {
    return Array.isArray(argv) && argv.includes(INSTALLER_SHUTDOWN_ARGUMENT);
}

function shouldQuitOnWindowClose(isQuitting) {
    return isQuitting !== true;
}

module.exports = { INSTALLER_SHUTDOWN_ARGUMENT, isInstallerShutdownRequest, shouldQuitOnWindowClose };
