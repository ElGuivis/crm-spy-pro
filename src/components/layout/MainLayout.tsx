import { ReactNode, useState } from "react";
import { Sidebar } from "@/components/layout/Sidebar";
import { MobileNav } from "@/components/layout/MobileNav";
import { NotificationDropdown } from "@/components/layout/NotificationDropdown";
import { GlobalSearch } from "@/components/layout/GlobalSearch";
import { useLocation } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { PageTransition } from "@/components/common/PageTransition";
import { OnboardingTour } from "@/components/onboarding/OnboardingTour";
import { ChangelogDialog } from "@/components/help/ChangelogDialog";
import { MobileMenuProvider } from "@/contexts/MobileMenuContext";
import { useHandoffAlert } from "@/hooks/useHandoffAlert";
import { usePushKeepAlive } from "@/hooks/usePushKeepAlive";
import { WhatsAppHealthBanner } from "@/components/layout/WhatsAppHealthBanner";
import { useVisualViewport } from "@/hooks/useVisualViewport";

interface MainLayoutProps {
  children: ReactNode;
}

const FULLSCREEN_ROUTES = ['/atendimentos'];

export function MainLayout({ children }: MainLayoutProps) {
  const location = useLocation();
  useHandoffAlert();
  usePushKeepAlive();
  const isFullscreen = FULLSCREEN_ROUTES.includes(location.pathname);
  const isMobile = useIsMobile();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // celular: a tela cheia acompanha a área visível (teclado do iPhone, app instalado)
  useVisualViewport(isFullscreen && isMobile);

  return (
    <MobileMenuProvider value={() => setMobileMenuOpen(true)}>
    <div className="min-h-screen bg-background">
      {/* Mobile Nav Header */}
      {isMobile && !isFullscreen && (
        <MobileNav onMenuToggle={() => setMobileMenuOpen(true)} />
      )}

      {/* Sidebar */}
      <Sidebar
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
      />
      
      {/* Main Content */}
      <main className={cn(
        "transition-all duration-300",
        isMobile ? (isFullscreen ? "" : "pt-mobile-nav") : "pl-64"
      )}>
        {/* Desktop Header - hidden on mobile and fullscreen routes */}
        {!isFullscreen && !isMobile && (
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 px-6">
            <div className="flex items-center gap-4" />
            <div className="flex items-center gap-3">
              <GlobalSearch />
              <ChangelogDialog />
              <NotificationDropdown />
            </div>
          </header>
        )}

        {/* Número de WhatsApp com problema (alarme da VPS) */}
        {!isFullscreen && <WhatsAppHealthBanner />}

        {/* Tela cheia: coluna com o aviso em cima e a página embaixo (o aviso flutuante cobria o botão de enviar) */}
        {isFullscreen ? (
          <div className={cn("flex flex-col", isMobile ? "app-viewport-shell" : "h-screen")}>
            <WhatsAppHealthBanner />
            {children}
          </div>
        ) : (
          <div className="p-4 md:p-6">
            <PageTransition>
              {children}
            </PageTransition>
          </div>
        )}
      </main>
      <OnboardingTour />
    </div>
    </MobileMenuProvider>
  );
}
