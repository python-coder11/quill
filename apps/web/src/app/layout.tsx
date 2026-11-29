import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/ibm-plex-sans';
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
    { media: '(prefers-color-scheme: dark)', color: '#1b1917' },
    { media: '(prefers-color-scheme: light)', color: '#f7f3ec' },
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
