import { useEffect, useRef, useState } from "react";
import { useClerk, useUser } from "@clerk/react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  BookMarked,
  CalendarDays,
  Compass,
  Film,
  History,
  Home,
  LogOut,
  Menu,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Star,
  Tv,
  UserRound
} from "lucide-react";
import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Dialog,
  DialogContent,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle
} from "@fishy/ui";

type NavItem = { label: string; href: string; icon: typeof Home };

const primaryNav: NavItem[] = [
  { label: "Home", href: "/", icon: Home },
  { label: "Discover", href: "/discover", icon: Compass },
  { label: "Movies", href: "/movies", icon: Film },
  { label: "TV Shows", href: "/tv-shows", icon: Tv },
  { label: "Anime", href: "/anime", icon: Sparkles },
  { label: "Picks", href: "/best", icon: Star }
];

const libraryNav: NavItem[] = [
  { label: "Bookmarks", href: "/bookmark", icon: BookMarked },
  { label: "Releases", href: "/releases", icon: CalendarDays },
  { label: "History", href: "/history", icon: History }
];

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      to="/home"
      className="group flex items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="grid h-9 w-9 place-items-center rounded-lg border border-primary/35 bg-primary/12 font-mono text-xs font-bold tracking-tight text-primary transition-colors group-hover:bg-primary/20">
        FS
      </span>
      {!compact && (
        <span className="font-display text-[1.05rem] font-semibold tracking-tight text-foreground">
          FishyStream
        </span>
      )}
    </Link>
  );
}

function NavLink({
  item,
  collapsed,
  mobile = false,
  onNavigate
}: {
  item: NavItem;
  collapsed?: boolean;
  mobile?: boolean;
  onNavigate?: () => void;
}) {
  const location = useLocation();
  const backgroundLocation = {
    pathname: location.pathname,
    search: location.search,
    hash: location.hash
  };
  const active =
    item.href === "/" ? location.pathname === "/" : location.pathname.startsWith(item.href);
  const Icon = item.icon;
  return (
    <Link
      to={item.href}
      state={item.href === "/settings" ? { backgroundLocation } : undefined}
      onClick={onNavigate}
      title={collapsed ? item.label : undefined}
      aria-current={active ? "page" : undefined}
      className={`group relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-[background-color,color,transform] hover:translate-x-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        active
          ? "bg-primary/10 text-primary ring-1 ring-primary/20 before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary"
          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      } ${collapsed ? "justify-center px-0 xl:justify-start xl:px-3" : ""} ${mobile ? "min-w-0 flex-1 flex-col justify-center gap-1 rounded-xl px-1 py-1 text-[10px] leading-none hover:translate-x-0 before:hidden" : ""}`}
    >
      <Icon className={mobile ? "h-5 w-5 shrink-0" : "h-4.5 w-4.5 shrink-0"} />
      <span
        className={mobile ? "block max-w-full truncate" : collapsed ? "hidden xl:block" : "block"}
      >
        {item.label}
      </span>
    </Link>
  );
}

function SearchDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const backgroundLocation = {
    pathname: location.pathname,
    search: location.search,
    hash: location.hash
  };
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);
  const go = (href: string) => {
    onOpenChange(false);
    navigate(href, href === "/settings" ? { state: { backgroundLocation } } : undefined);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-content-modal="true"
        className="media-surface w-[calc(100%-2rem)] max-w-2xl overflow-hidden rounded-xl p-0"
      >
        <Command className="bg-transparent">
          <CommandInput
            ref={inputRef}
            placeholder="Search titles or jump to a page…"
            className="h-14 text-base"
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const value = event.currentTarget.value.trim();
                if (value) go(`/search?q=${encodeURIComponent(value)}`);
              }
            }}
          />
          <CommandList className="max-h-[min(26rem,60dvh)] p-2">
            <CommandEmpty className="py-8 text-muted-foreground">
              Press Enter to search the catalog.
            </CommandEmpty>
            <CommandGroup heading="Go to">
              {[
                ...primaryNav,
                ...libraryNav,
                { label: "Settings", href: "/settings", icon: Settings },
                { label: "DMCA & Legal", href: "/dmca", icon: ShieldAlert }
              ].map((item) => (
                <CommandItem
                  key={item.href}
                  value={item.label}
                  onSelect={() => go(item.href)}
                  className="gap-3 rounded-lg px-3 py-2.5"
                >
                  <item.icon className="h-4 w-4 text-primary" />
                  {item.label}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="Search">
              <CommandItem
                value="Search movies and television"
                onSelect={() => go("/search")}
                className="gap-3 rounded-lg px-3 py-2.5"
              >
                <Search className="h-4 w-4 text-primary" />
                Open catalog search
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export function Header() {
  const { isSignedIn, user } = useUser();
  const { signOut } = useClerk();
  const navigate = useNavigate();
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = target?.matches("input, textarea, select, [contenteditable='true']");
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === "/" && !editing) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <a className="skip-to-content" href="#main-content">
        Skip to content
      </a>
      <aside data-fishy-navigation="desktop" className="app-rail flex-col px-3 py-5">
        <div className="mb-9 px-2 xl:px-1">
          <span className="xl:hidden">
            <Brand compact />
          </span>
          <span className="hidden xl:block">
            <Brand />
          </span>
        </div>
        <p className="section-kicker mb-2 hidden px-3 xl:block">Explore</p>
        <nav className="space-y-1" aria-label="Primary navigation">
          {primaryNav.map((item) => (
            <NavLink key={item.href} item={item} collapsed />
          ))}
        </nav>
        <div className="my-5 border-t border-border/60" />
        <p className="section-kicker mb-2 hidden px-3 xl:block">Library</p>
        <nav className="space-y-1" aria-label="Library navigation">
          {libraryNav.map((item) => (
            <NavLink key={item.href} item={item} collapsed />
          ))}
        </nav>
        <div className="mt-auto space-y-1 border-t border-border/60 pt-3">
          <Button
            variant="secondary"
            onClick={() => setSearchOpen(true)}
            className="h-11 w-full justify-center rounded-lg px-0 xl:justify-start xl:px-3"
          >
            <Search className="h-4.5 w-4.5 shrink-0" />
            <span className="hidden xl:inline">Search</span>
            <kbd className="ml-auto hidden rounded border border-border/80 px-1.5 py-0.5 text-[11px] text-muted-foreground xl:inline">
              ⌘K
            </kbd>
          </Button>
          {isSignedIn ? (
            <>
              <Button
                variant="ghost"
                onClick={() =>
                  navigate("/settings", {
                    state: {
                      backgroundLocation: {
                        pathname: location.pathname,
                        search: location.search,
                        hash: location.hash
                      }
                    }
                  })
                }
                className="h-11 w-full justify-center rounded-lg px-0 text-muted-foreground xl:justify-start xl:px-3"
              >
                <UserRound className="h-4.5 w-4.5 shrink-0" />
                <span className="hidden max-w-36 truncate xl:inline">
                  {user?.firstName ?? "Account"}
                </span>
              </Button>
              <Button
                variant="ghost"
                onClick={() => signOut()}
                className="h-11 w-full justify-center rounded-lg px-0 text-destructive hover:bg-destructive/10 hover:text-destructive xl:justify-start xl:px-3"
              >
                <LogOut className="h-4.5 w-4.5 shrink-0" />
                <span className="hidden xl:inline">Sign out</span>
              </Button>
            </>
          ) : (
            <Button
              onClick={() => navigate("/sign-in")}
              className="h-11 w-full justify-center rounded-lg px-0 xl:px-3"
            >
              {" "}
              <span className="hidden xl:inline">Sign in</span>
              <UserRound className="h-4.5 w-4.5 xl:hidden" />
            </Button>
          )}
        </div>
      </aside>

      <header className="app-topbar bg-background/88 backdrop-blur-xl">
        <Brand />
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11"
            onClick={() => setSearchOpen(true)}
            aria-label="Search"
          >
            <Search className="h-5 w-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </Button>
        </div>
      </header>
      <nav data-fishy-navigation="mobile" className="app-bottom-nav" aria-label="Mobile navigation">
        <div className="mx-auto flex max-w-md items-stretch justify-between gap-1">
          {primaryNav.slice(0, 2).map((item) => (
            <NavLink key={item.href} item={item} collapsed mobile />
          ))}
          <Button
            variant="ghost"
            className="min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-xl px-1 py-1 text-[10px] leading-none"
            onClick={() => setSearchOpen(true)}
            aria-label="Search"
          >
            <Search className="h-5 w-5 shrink-0" />
            <span>Search</span>
          </Button>
          <NavLink item={libraryNav[0]!} collapsed mobile />
          <Button
            variant="ghost"
            className="min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-xl px-1 py-1 text-[10px] leading-none"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5 shrink-0" />
            <span>More</span>
          </Button>
        </div>
      </nav>

      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent
          side="right"
          data-content-modal="true"
          className="max-h-dvh w-[min(22rem,calc(100vw-1rem))] overflow-y-auto border-border/70 bg-background p-4"
        >
          <SheetHeader className="mb-5">
            <SheetTitle>
              <Brand />
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-1">
            {primaryNav.slice(2).map((item) => (
              <NavLink key={item.href} item={item} onNavigate={() => setMenuOpen(false)} />
            ))}
            <div className="my-4 border-t border-border/60" />
            {libraryNav.slice(1).map((item) => (
              <NavLink key={item.href} item={item} onNavigate={() => setMenuOpen(false)} />
            ))}
            <NavLink
              item={{ label: "Settings", href: "/settings", icon: Settings }}
              onNavigate={() => setMenuOpen(false)}
            />
            {isSignedIn ? (
              <Button
                variant="ghost"
                className="mt-3 w-full justify-start gap-3 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => signOut()}
              >
                <UserRound className="h-4.5 w-4.5" />
                Sign out
              </Button>
            ) : (
              <Button className="mt-4 w-full" onClick={() => navigate("/sign-in")}>
                Sign in
              </Button>
            )}
          </div>
        </SheetContent>
      </Sheet>
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </>
  );
}
