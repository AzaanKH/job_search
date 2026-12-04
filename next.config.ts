import type { NextConfig } from "next";

// `npm run dev:lan` serves the app to other devices at home. Next refuses
// dev requests from other origins unless they are listed, so name the
// addresses you open it from, e.g. LAN_DEV_ORIGINS=192.168.1.20,desktop.local
const lanOrigins = (process.env.LAN_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  ...(lanOrigins.length ? { allowedDevOrigins: lanOrigins } : {}),
  serverExternalPackages: ["better-sqlite3", "pdfjs-dist", "mammoth", "imapflow"],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
