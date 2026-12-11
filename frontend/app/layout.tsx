import './globals.css';
import './dark.css';
import './explorer.css';
import './observatory.css';
export const metadata = { title: 'Ignis — Build the next. Know the rest.', description: 'Evidence-backed prior-art analysis for software ideas.' };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }
