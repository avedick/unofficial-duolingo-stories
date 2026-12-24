"use client";

import Link from "next/link";
import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import React, { useEffect, useState, useSyncExternalStore } from "react";
import Button from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { authClient } from "@/lib/auth-client";
import { resetPostHogUser } from "@/lib/posthog-user";
import { isAdmin, isContributor } from "@/lib/userInterface";

function themeToLightOrDark(
  theme: string | null,
): "light" | "dark" | undefined {
  if (theme === "light") return "light";
  if (theme === "dark") return "dark";
  return undefined;
}

function get_current_theme(): "light" | "dark" | undefined {
  // it's currently saved in the document?
  if (
    typeof document !== "undefined" &&
    document.body.dataset.theme &&
    document.body.dataset.theme !== "undefined"
  ) {
    return themeToLightOrDark(document.body.dataset.theme);
  }
  if (typeof window !== "undefined") {
    // it has been previously saved in the window?
    if (
      window.localStorage.getItem("theme") !== undefined &&
      window.localStorage.getItem("theme") !== "undefined"
    ) {
      return themeToLightOrDark(window.localStorage.getItem("theme"));
    }
    // or the user has a preference?
    if (window.matchMedia("(prefers-color-scheme: dark)").matches)
      return "dark";
    return "light";
  }
  // or we don't know yet
  return undefined;
}

function useDarkLight() {
  const [activeTheme, setActiveTheme] = useState<"light" | "dark" | undefined>(
    undefined,
  );
  const inactiveTheme = activeTheme === "light" ? "dark" : "light";

  useEffect(() => {
    if (activeTheme === undefined) {
      setActiveTheme(get_current_theme());
    } else {
      document.body.dataset.theme = activeTheme;
      window.localStorage.setItem("theme", activeTheme);
    }
  }, [activeTheme]);

  return {
    set: setActiveTheme,
    toggle: () => setActiveTheme(inactiveTheme),
    value: activeTheme,
  };
}

function subscribeOnline(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  window.addEventListener("pageshow", onStoreChange);
  return () => {
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener("pageshow", onStoreChange);
  };
}

function getOnlineSnapshot(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.onLine !== "boolean"
  ) {
    return true;
  }
  return navigator.onLine;
}

function useIsOnline() {
  return useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
}

export function LogInButton({
  onSessionRefresh,
}: {
  onSessionRefresh?: () => void;
} = {}) {
  const router = useRouter();
  const isOnline = useIsOnline();
  const [showOfflineNotice, setShowOfflineNotice] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(false);

  useEffect(() => {
    if (isOnline && showOfflineNotice) {
      setShowOfflineNotice(false);
    }
  }, [isOnline, showOfflineNotice]);

  useEffect(() => {
    if (!showOfflineNotice) return;
    const timer = window.setTimeout(() => {
      setShowOfflineNotice(false);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [showOfflineNotice]);

  const handleLoginClick = async () => {
    if (!getOnlineSnapshot()) {
      setShowOfflineNotice(true);
      return;
    }

    setShowOfflineNotice(false);
    if (isCheckingSession) return;
    setIsCheckingSession(true);

    try {
      const freshSession = await Promise.race([
        authClient.getSession({
          query: { disableCookieCache: true },
        }),
        new Promise<null>((resolve) => {
          window.setTimeout(() => resolve(null), 1_200);
        }),
      ]);
      if (freshSession?.data?.user) {
        onSessionRefresh?.();
        router.refresh();
        setIsCheckingSession(false);
        return;
      }
    } catch {
      // Proceed to sign-in page if probing current session fails
    }

    const originPathname =
      typeof window !== "undefined" ? window.location.pathname : "";
    router.push("/auth/signin");

    window.setTimeout(() => {
      setIsCheckingSession(false);
      if (
        typeof window !== "undefined" &&
        getOnlineSnapshot() &&
        window.location.pathname === originPathname &&
        window.location.pathname !== "/auth/signin"
      ) {
        window.location.assign("/auth/signin");
      }
    }, 1_200);
  };

  return (
    <div className="relative inline-flex items-center">
      <Button
        onClick={() => {
          void handleLoginClick();
        }}
        data-cy="login-button"
      >
        Log in
      </Button>
      {showOfflineNotice && (
        <div
          role="status"
          className="absolute right-0 top-full z-50 mt-2 w-60 rounded-lg border border-red-300 bg-[var(--body-background)] p-2.5 text-left text-[calc(12/16*1rem)] font-semibold text-red-700 shadow-lg"
        >
          You are offline. Reconnect to the internet to log in.
        </div>
      )}
    </div>
  );
}

export function LoggedInButton({
  page,
  course_id,
  user,
  onSessionRefresh,
}: {
  page: string;
  course_id?: string;
  user?: {
    name?: string | null;
    image?: string | null;
    role?: boolean | string | null;
    admin?: boolean | null;
  };
  onSessionRefresh?: () => void;
}) {
  const controls = useDarkLight();
  const isOnline = useIsOnline();

  const segment = useSelectedLayoutSegments();
  if (course_id === "segment") {
    if (segment[0] === "course") course_id = segment[1];
    else course_id = segment[0];
  }

  let editor_link = "/editor";
  if (course_id && course_id.includes("-"))
    editor_link = "/editor/course/" + course_id;
  let stories_link = "/";
  if (course_id) stories_link = "/" + course_id;

  if (user === undefined) {
    return <LogInButton onSessionRefresh={onSessionRefresh} />;
  }

  const canContribute = isContributor(user ?? null);
  const isAdminUser = isAdmin(user ?? null);
  const dropdownButtonClass =
    "w-full overflow-hidden text-left text-[var(--text-color)] no-underline [text-overflow:ellipsis] whitespace-nowrap";

  return (
    <Menu>
      <MenuTrigger
        className="flex h-[50px] w-[50px] min-w-[50px] items-center justify-center rounded-[30px] bg-[var(--profile-background)] p-0 text-center text-[28px] leading-none uppercase text-[var(--profile-text)] outline-none transition hover:brightness-95 focus-visible:ring-2 focus-visible:ring-[var(--button-background)] focus-visible:ring-offset-2"
        data-cy="user-button"
        aria-label="Open user menu"
        style={user?.image ? { backgroundImage: `url('${user?.image}')` } : {}}
      >
        {(user.name ?? "").substring(0, 1)}
      </MenuTrigger>
      <MenuContent
        align="end"
        className="w-[180px] overflow-visible"
        sideOffset={10}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-[12px] right-[11px] h-[13px] w-[28px] overflow-hidden"
        >
          <svg
            viewBox="0 0 28 13"
            className="absolute inset-0 h-[13px] w-[28px]"
            aria-hidden="true"
          >
            <path
              d="M14 0.5 Q15.5 0.5 16.5 1.7 L28 13 H0 L11.5 1.7 Q12.5 0.5 14 0.5 Z"
              fill="var(--header-border)"
            />
            <path
              d="M14 1.5 Q15 1.5 15.8 2.4 L26 13 H2 L12.2 2.4 Q13 1.5 14 1.5 Z"
              fill="var(--body-background)"
            />
          </svg>
        </div>
        <MenuItem
          render={
            <Link
              className={dropdownButtonClass}
              href={"/profile"}
              data-cy="user-profile"
            />
          }
        >
          Profile
        </MenuItem>
        <MenuItem
          className="button_dark_mode"
          data-cy="user-lightdark"
          onSelect={() => {
            controls.toggle();
          }}
        >
          {controls.value === "light"
            ? "Dark Mode"
            : controls.value === "dark"
              ? "Light Mode"
              : "Light/Dark"}
        </MenuItem>
        {canContribute && page !== "stories" ? (
          <MenuItem
            render={
              <Link
                className={dropdownButtonClass}
                href={stories_link}
                data-cy="user-stories"
              />
            }
          >
            Stories
          </MenuItem>
        ) : null}
        {canContribute && page !== "editor" ? (
          <MenuItem
            render={
              <Link
                className={dropdownButtonClass}
                href={editor_link}
                data-cy="user-editor"
              />
            }
          >
            Editor
          </MenuItem>
        ) : null}
        {canContribute && page !== "docs" ? (
          <MenuItem
            render={
              <Link
                className={dropdownButtonClass}
                href={"/docs"}
                data-cy="user-docs"
              />
            }
          >
            Docs
          </MenuItem>
        ) : null}
        {isAdminUser && page !== "admin" ? (
          <MenuItem
            render={
              <Link
                className={dropdownButtonClass}
                href={"/admin"}
                data-cy="user-admin"
              />
            }
          >
            Admin
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem
          data-cy="user-logout"
          disabled={!isOnline}
          onSelect={async () => {
            if (!isOnline) return;
            await authClient.signOut();
            resetPostHogUser();
            window.location.href = "/";
          }}
        >
          {isOnline ? "Log out" : "Log out (offline)"}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
