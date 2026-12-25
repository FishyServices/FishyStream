import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { isNativePlatform } from "@fishy/mobile";
import { ClerkProvider, useAuth } from "@clerk/react";
import { applyFishyTheme } from "@fishy/ui";
import { ConvexProviderWithAuth, ConvexReactClient } from "convex/react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { App } from "./App";
import { SignInPage } from "../pages/SignInPage";
import { SignUpPage } from "../pages/SignUpPage";
import { WatchPage } from "../pages/WatchPage";
import { MediaBrowsePage } from "../pages/MediaBrowsePage";
import { OwnersPicksPage } from "../pages/OwnersPicksPage";
import { BookmarkPage } from "../pages/BookmarkPage";
import { ReleaseCalendarPage } from "../pages/ReleaseCalendarPage";
import { WatchHistoryPage } from "../pages/WatchHistoryPage";
import { SearchPage } from "../pages/SearchPage";
import { SettingsPage } from "../pages/SettingsPage";
import { RecommendationsPage } from "../pages/RecommendationsPage";
import { DmcaPage } from "../pages/DmcaPage";
import { GlobalBookmarkProvider } from "../features/library/useBookmark";
import { WatchProgressProvider } from "../features/library/useWatchProgress";
import { AppSettingsProvider } from "../features/settings/useAppSettings";
import { trackPageView } from "../shared/analytics";
import "../index.css";

const isNativeShell = isNativePlatform();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.error("Service worker registration failed:", error);
    });
  });
}

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
if (!publishableKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in environment");
}

const convexUrl = import.meta.env.VITE_CONVEX_URL;
if (!convexUrl) {
  throw new Error("Missing VITE_CONVEX_URL in environment");
}

const convex = new ConvexReactClient(convexUrl);

applyFishyTheme({
  mode: "dark",
  density:
    isNativeShell || window.matchMedia("(max-width: 768px)").matches ? "touch" : "comfortable"
});

function useStableConvexClerkAuth() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const getTokenRef = useRef(getToken);

  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  const fetchAccessToken = useCallback(
    async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
      try {
        return await getTokenRef.current({
          template: "convex",
          skipCache: forceRefreshToken
        });
      } catch {
        return null;
      }
    },
    []
  );

  return useMemo(
    () => ({
      isLoading: !isLoaded,
      isAuthenticated: isSignedIn ?? false,
      fetchAccessToken
    }),
    [fetchAccessToken, isLoaded, isSignedIn]
  );
}

function AnalyticsRouteTracker() {
  const { pathname } = useLocation();

  useEffect(() => {
    trackPageView(pathname);
  }, [pathname]);

  return null;
}

function RoutedApp() {
  const location = useLocation();
  return (
    <>
      <AnalyticsRouteTracker />
      <GlobalBookmarkProvider>
        <WatchProgressProvider>
          <Routes
            location={
              location.pathname === "/settings"
                ? (location.state?.backgroundLocation ?? {
                    ...location,
                    pathname: "/home",
                    search: "",
                    hash: ""
                  })
                : location
            }
          >
            <Route path="/sign-in/*" element={<SignInPage />} />
            <Route path="/sign-up/*" element={<SignUpPage />} />
            <Route path="/watch/:id" element={<WatchPage />} />
            <Route path="/movies" element={<MediaBrowsePage mode="movie" />} />
            <Route path="/tv-shows" element={<MediaBrowsePage mode="tv" />} />
            <Route path="/anime" element={<MediaBrowsePage mode="anime" />} />
            <Route path="/best" element={<OwnersPicksPage />} />
            <Route path="/bookmark" element={<BookmarkPage />} />
            <Route path="/releases" element={<ReleaseCalendarPage />} />
            <Route path="/history" element={<WatchHistoryPage />} />
            <Route path="/recommendations" element={<RecommendationsPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/discover" element={<App />} />
            <Route path="/dmca" element={<DmcaPage />} />
            <Route path="/home" element={<App />} />
            <Route path="/" element={<Navigate to="/home" replace />} />
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Routes>
          {location.pathname === "/settings" ? <SettingsPage /> : null}
        </WatchProgressProvider>
      </GlobalBookmarkProvider>
    </>
  );
}

function AppShell() {
  const auth = useAuth();

  if (!auth.isLoaded) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="relative flex h-12 w-12 items-center justify-center">
            <div className="absolute inset-0 rounded-xl bg-primary/20 animate-pulse" />
            <div className="absolute inset-0 rounded-xl border-2 border-primary/40 animate-pulse" />
            <div className="h-5 w-5 border-2 border-primary border-t-transparent rounded-full animate-spin relative z-10" />
          </div>
          <span className="text-xs font-medium tracking-wide text-muted-foreground">
            Loading FishyStream…
          </span>
        </div>
      </div>
    );
  }

  return (
    <ConvexProviderWithAuth client={convex} useAuth={useStableConvexClerkAuth}>
      <AppSettingsProvider>
        <BrowserRouter>
          <RoutedApp />
        </BrowserRouter>
      </AppSettingsProvider>
    </ConvexProviderWithAuth>
  );
}

createRoot(document.getElementById("root")!).render(
  <ClerkProvider
    publishableKey={publishableKey}
    signInUrl="/sign-in"
    signUpUrl="/sign-up"
    afterSignOutUrl="/home"
    appearance={{
      variables: {
        colorPrimary: "oklch(0.62 0.1 182)",
        borderRadius: "0.75rem",
        fontFamily: "system-ui, Segoe UI, sans-serif"
      }
    }}
  >
    <AppShell />
  </ClerkProvider>
);
