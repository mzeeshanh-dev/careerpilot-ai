import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS } from '../shared/channels'

const allowed = new Set<string>(CHANNELS)
contextBridge.exposeInMainWorld('careerpilot', {
  call: (channel: string, payload?: unknown) => (allowed.has(channel) ? ipcRenderer.invoke('api', channel, payload) : Promise.resolve({ ok: false, error: 'unknown channel' })),
  importMasterCv: () => ipcRenderer.invoke('host.importMasterCv'),
  saveDocumentPdf: (id: number) => ipcRenderer.invoke('host.saveDocumentPdf', id),
  saveCsv: () => ipcRenderer.invoke('host.saveCsv')
})
