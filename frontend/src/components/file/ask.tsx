"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/field";
import { ask, type Answer } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

/** Questions about one file. The server answers each on its own and does not know the ones before. */
export function Ask({ fileId }: { fileId: string }) {
  const [text, setText] = useState("");
  const [answered, setAnswered] = useState<{ question: string; answer: Answer }[]>([]);
  const send = useMutation({
    mutationFn: (question: string) => ask(question, fileId),
    onSuccess: (answer, question) => {
      setAnswered((old) => [...old, { question, answer }]);
      setText("");
    },
  });

  return (
    <>
      <div aria-live="polite" className="space-y-4">
        {answered.map(({ question, answer }, index) => (
          <div key={index}>
            <p className="wrap-anywhere font-medium">{question}</p>
            <p className="mt-1 wrap-anywhere whitespace-pre-line text-reading">{answer.answer}</p>
            {answer.confidence === "low" && <p className="mt-1 text-warn">Fylo is not sure about this answer.</p>}
            {answer.citations.map(({ snippet }, citation) => (
              <blockquote key={citation} className="mt-2 border-l-2 border-line pl-3 wrap-anywhere text-ink-2">
                {snippet}
              </blockquote>
            ))}
          </div>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) send.mutate(text.trim());
        }}
        className="mt-3 flex gap-2"
      >
        <input
          type="text"
          aria-label="Question about this file"
          placeholder="What is this about?"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
          className={`${inputClass} min-w-0 flex-1`}
        />
        <Button type="submit" loading={send.isPending}>
          Ask
        </Button>
      </form>
      {send.error && (
        <p role="alert" className="mt-2 text-bad">
          {errorMessage(send.error)}
        </p>
      )}
      <p className="mt-2 text-caption text-ink-2">Your question and text from this file are sent to Google Gemini.</p>
    </>
  );
}
