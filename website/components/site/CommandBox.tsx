'use client';
import { useState } from 'react';

/** An install command with a working copy button. */
export function CommandBox({ command, prompt = '$' }: { command: string; prompt?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked: the command stays selectable */
    }
  };
  return (
    <div className="site-cmd">
      <code>
        <span aria-hidden="true">{prompt} </span>
        {command}
      </code>
      <button type="button" onClick={copy} aria-label={`Copy: ${command}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}
