export {}
declare global {
  interface Window {
    careerpilot: {
      call(channel: string, payload?: unknown): Promise<{ ok: true; data: any } | { ok: false; error: string }>
      importMasterCv(): Promise<{ ok: boolean; data?: string | null; error?: string }>
      saveDocumentPdf(id: number): Promise<{ ok: boolean; data?: string | null; error?: string }>
      saveCsv(): Promise<{ ok: boolean; data?: string | null; error?: string }>
    }
  }
}
