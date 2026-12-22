import React, { useEffect, useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadMarkdown } from "../siteBuildFlow/buildFlowMarkdown";

/** Puts text on the clipboard; falls back to a hidden field where the clipboard API is refused. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      el.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Copy and Download .md for one piece of content. `content` is a function that returns the Markdown, so it is
 * built when asked for and always matches what is on the page.
 */
export default function CopyDownload({ filename, content, disabled = false, copyLabel = "Copy", downloadLabel = "Download .md" }) {
  const [state, setState] = useState("");
  useEffect(() => {
    if (!state) return undefined;
    const t = setTimeout(() => setState(""), 2000);
    return () => clearTimeout(t);
  }, [state]);
  const copy = async () => setState((await copyText(content())) ? "copied" : "failed");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={copy}>
        {state === "copied" ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
        {state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : copyLabel}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => downloadMarkdown(filename, content())}>
        <Download className="mr-1.5 h-3.5 w-3.5" />
        {downloadLabel}
      </Button>
    </span>
  );
}
