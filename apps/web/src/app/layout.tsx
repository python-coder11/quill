import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter';
import './globals.css';
import './mail.css';
import { Pwa } from './pwa';

export const metadata: Metadata = {
  title: 'Quill',
  manifest: '/site.webmanifest',
  icons: { icon: '/quill-icon-192.png', apple: '/quill-icon-192.png' },
  description: 'Sign in to your Quill account.',
};

export const viewport: Viewport = {
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#131826' },
    { media: '(prefers-color-scheme: light)', color: '#f2f3f9' },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Pwa />
      </body>
    </html>
  );
}
