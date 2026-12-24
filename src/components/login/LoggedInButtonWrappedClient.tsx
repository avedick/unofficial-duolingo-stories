"use client";

import React, { useCallback, useEffect } from "react";
import { LoggedInButton, LogInButton } from "@/components/login/loggedinbutton";
import { authClient } from "@/lib/auth-client";

export function LoggedInButtonWrappedClient(props: {
  course_id?: string;
  page: string;
}) {
  const { course_id, page } = props;
  const { data: session, refetch } = authClient.useSession();

  const refreshSession = useCallback(() => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    void refetch();
  }, [refetch]);

  // Re-validate auth session whenever connectivity returns or page restores from bfcache
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOnline = () => {
      refreshSession();
    };
    const handlePageShow = () => {
      refreshSession();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [refreshSession]);

  const sessionUser = session?.user as
    | {
        role?: string;
        name?: string | null;
        image?: string | null;
      }
    | undefined;

  const user = sessionUser ? sessionUser : undefined;

  return (
    <>
      {user ? (
        <LoggedInButton
          page={page}
          course_id={course_id}
          user={user}
          onSessionRefresh={refreshSession}
        />
      ) : (
        <LogInButton onSessionRefresh={refreshSession} />
      )}
    </>
  );
}
