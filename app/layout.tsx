import type { Metadata, Viewport } from "next";
import "./globals.css";
import { SwRegister } from "./components/swRegister";

export const metadata: Metadata = {
  title: "Photos",
  description: "Bibliothèque photo personnelle",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent" },
  icons: { apple: "/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: "#0f1115",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="fr">
      <body className="min-h-dvh antialiased">
        <SwRegister />
        {children}
      </body>
    </html>
  );
}
