import { TrayBar } from '@/components/marketplace/tray';

// The selection bar stays across every marketplace page.
export default function MarketplaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <TrayBar />
    </>
  );
}
