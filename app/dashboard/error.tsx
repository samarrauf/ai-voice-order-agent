"use client";

import { useEffect } from "react";
import { Button, ErrorState } from "@/components/ui";

// Friendly screen for an unexpected error on any dashboard page (the shell stays).
export default function DashboardError({ error, retry }: { error: Error; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <ErrorState
      title="Something went wrong"
      message="This page could not be shown. Try again; if it keeps happening, check the internet connection."
      action={
        <Button variant="primary" onClick={() => retry()}>
          Try again
        </Button>
      }
    />
  );
}
