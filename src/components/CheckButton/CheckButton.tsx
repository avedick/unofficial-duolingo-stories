import React from "react";
import type { ChoiceButtonState } from "@/lib/story/choice_button_state";
import { cn } from "@/lib/utils";

function CheckButton({
  type,
  compact = false,
}: {
  type: ChoiceButtonState;
  compact?: boolean;
}) {
  const className = cn(
    "relative block h-[42px] min-w-10 shrink-0 select-none rounded-[9px] border-2 border-b-4 border-[var(--color_base_border)] bg-[var(--color_base_background)] text-[var(--color_base_color)]",
    type === "done" &&
      "border-[var(--color_disabled_border-color)] border-b-2 bg-[var(--color_disabled_background)] text-[var(--color_disabled_color)]",
    type === "right" &&
      "border-[var(--color_right_border-color)] bg-[var(--color_right_background)] text-[var(--color_right_color)]",
    type === "false" &&
      "animate-[story-checkbutton-false-to-disabled_1.5s] border-[var(--color_disabled_border-color)] border-b-2 bg-[var(--color_disabled_background)] text-[var(--color_disabled_color)]",
    compact && "h-8 min-w-8 rounded-[7px] border-b-2",
  );

  return (
    // Decorative: the answer around it is the control.
    <span aria-hidden="true" className={className} data-cy="button">
      {type === "right" ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            className={cn("h-5 w-5", compact && "h-4 w-4")}
          >
            <path
              d="M5 12.5L10 17.5L19 7.5"
              stroke="currentColor"
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      ) : null}
      {type === "false" ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            className={cn("h-5 w-5", compact && "h-4 w-4")}
          >
            <path
              d="M7 7L17 17M17 7L7 17"
              stroke="currentColor"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          </svg>
        </span>
      ) : null}
    </span>
  );
}

export default CheckButton;
