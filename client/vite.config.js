const backend = process.env.KRIKBUZZ_API_TARGET || "http://127.0.0.1:5000";

export default {
  esbuild: { jsx: "automatic" },
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: backend, changeOrigin: true },
      "/socket.io": { target: backend, changeOrigin: true, ws: true },
      "/ws": { target: backend, changeOrigin: true, ws: true },
    },
  },
};
