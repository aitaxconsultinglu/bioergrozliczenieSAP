import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// base musi odpowiadać nazwie repozytorium - aplikacja stoi pod
// aitaxconsultinglu.github.io/<repozytorium>/, a nie w korzeniu domeny. Workflow podaje
// VITE_BASE z nazwy repozytorium (dzięki temu kopia pod inną nazwą też działa);
// lokalnie zostaje dotychczasowa ścieżka.
export default defineConfig({
  base: process.env.VITE_BASE || '/bioergrozliczenieSAP/',
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
})
