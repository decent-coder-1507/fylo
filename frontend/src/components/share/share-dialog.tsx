"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TurnOffLinkDialog } from "@/components/share/turn-off-link-dialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { createShareLink, type ShareLink } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count, formatTimeLeft, splitPath } from "@/lib/format";
import { useShareLinks } from "@/lib/queries";
import { readDownloadLimit, whyEnded } from "@/lib/share-state";

const DAY = 24;
/** Such an address means "this computer" to whoever opens it */
const isOnlyHere = (url: string) => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
const LIFETIMES = [
  { hours: DAY, name: "1 day" },
  { hours: 7 * DAY, name: "7 days" },
  { hours: 30 * DAY, name: "30 days" },
  { hours: 365 * DAY, name: "1 year" },
];

export function ShareDialog({ file, onClose }: { file: { id: string; path: string }; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [hours, setHours] = useState(7 * DAY);
  const [limit, setLimit] = useState("");
  const [limitError, setLimitError] = useState<string | null>(null);
  const [turningOff, setTurningOff] = useState<ShareLink | null>(null);
  const { data: links, error: linksError } = useShareLinks(file.id);
  const create = useMutation({
    mutationFn: createShareLink,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shares"] }),
  });

  const { name } = splitPath(file.path);
  const created = create.data;
  const others = links?.filter((link) => link.id !== created?.id && !whyEnded(link)) ?? [];

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const { maxUses, error } = readDownloadLimit(limit);
    setLimitError(error ?? null);
    if (!error) create.mutate({ fileId: file.id, expiresInHours: hours, maxUses });
  };

  return (
    <Dialog title={`Share ${name}`} onClose={onClose}>
      {created ? (
        <div role="status">
          <p className="mb-3 wrap-anywhere text-pretty">
            {`Anyone with this link can download ${name} ${formatTimeLeft(created.expiresAt!)}`}
            {created.maxUses ? `, at most ${count(created.maxUses, "time")}.` : "."}
          </p>
          <div className="flex gap-2">
            <input
              readOnly
              autoFocus
              aria-label="Share link"
              value={created.shareUrl}
              onFocus={(event) => event.target.select()}
              className={`${inputClass} min-w-0 flex-1`}
            />
            <CopyButton text={created.shareUrl} label="Copy link" showLabel />
          </div>
          {isOnlyHere(created.shareUrl) && (
            <p className="mt-3 rounded-control bg-warn-soft px-3 py-2 text-warn text-pretty">
              This link only opens on this computer, because Fylo runs here without a public address. Others can use it
              once your server has one, as the setup guide describes.
            </p>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="share-lifetime" className="block font-medium">
              Works for
            </label>
            <select
              id="share-lifetime"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
              className={`${inputClass} mt-1.5 w-full`}
            >
              {LIFETIMES.map((lifetime) => (
                <option key={lifetime.hours} value={lifetime.hours}>
                  {lifetime.name}
                </option>
              ))}
            </select>
          </div>
          <Field
            label="Number of downloads"
            inputMode="numeric"
            autoComplete="off"
            placeholder="No limit"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            error={limitError}
            help="Leave it empty for no limit."
          />
          {create.error && (
            <p role="alert" className="text-bad">
              {errorMessage(create.error)}
            </p>
          )}
          <Button type="submit" variant="primary" loading={create.isPending} className="w-full">
            Create link
          </Button>
        </form>
      )}

      {linksError && (
        <p role="alert" className="mt-5 border-t border-line pt-4 text-bad">
          {`Couldn't check for other links to this file. ${errorMessage(linksError)}`}
        </p>
      )}
      {others.length > 0 && (
        <section className="mt-5 border-t border-line pt-4">
          <h3 className="font-medium">{created ? "Other links to this file" : "This file already has links"}</h3>
          <ul className="mt-1">
            {others.map((link) => (
              <li key={link.id} className="flex items-center gap-1">
                <p className="min-w-0 flex-1 text-ink-2">
                  {`Works ${link.expiresAt ? formatTimeLeft(link.expiresAt) : "until you turn it off"}, ${describeUse(link)}`}
                </p>
                <CopyButton text={link.shareUrl} label="Copy link" />
                <Button variant="quiet" className="!px-2.5" onClick={() => setTurningOff(link)}>
                  Turn off
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {turningOff && <TurnOffLinkDialog link={turningOff} onClose={() => setTurningOff(null)} />}
    </Dialog>
  );
}

/** "3 of 10 downloads", "no downloads yet" */
export const describeUse = ({ useCount, maxUses }: ShareLink) =>
  maxUses ? `${useCount.toLocaleString()} of ${count(maxUses, "download")}` : useCount ? count(useCount, "download") : "no downloads yet";
