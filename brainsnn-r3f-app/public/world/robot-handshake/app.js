import { mountTagPanel } from './tag.js';
import { mountHandshakePanel } from './handshake-ui.js';
import { createRecheckMonitor } from './monitor.js';

const handshakeRoot = document.getElementById('handshake');
let handshakePanel;
const specimen = mountTagPanel(document.getElementById('specimen'), () => handshakePanel?.invalidate());
const attachMonitor = createRecheckMonitor(handshakeRoot);
handshakePanel = mountHandshakePanel(handshakeRoot, specimen.current);
attachMonitor(handshakePanel.run);

const notes = document.getElementById('notes');
document.querySelector('a[href="#notes"]').addEventListener('click', () => { notes.open = true; });
