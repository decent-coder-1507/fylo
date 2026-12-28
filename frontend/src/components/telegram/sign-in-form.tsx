"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { sendCode, submitCode, submitPassword, type SignInStatus, type TelegramState } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

type Step = "phone" | "code" | "password";

const STEP_OF: Partial<Record<TelegramState, Step>> = { waiting_code: "code", waiting_password: "password" };

/** Signs the server in to Telegram: phone number, code, and a password for accounts that have one. */
export default function SignInForm({ state }: { state: TelegramState }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [phone, setPhone] = useState("");
  const [answer, setAnswer] = useState<SignInStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // The last answer is newer than the state the page asked for a few seconds ago
  const step: Step =
    answer?.status === "waiting_code" ? "code"
    : answer?.status === "waiting_password" ? "password"
    : answer ? "phone"
    : (STEP_OF[state] ?? "phone");

  const send = useMutation({
    mutationFn: (input: string) => ({ phone: sendCode, code: submitCode, password: submitPassword })[step](input),
    onSuccess: (result) => {
      setAnswer(result);
      setProblem(result.error ?? null);
      setValue("");
      return queryClient.invalidateQueries({ queryKey: ["status"] });
    },
    onError: (error) => setProblem(errorMessage(error)),
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const input = step === "password" ? value : value.replace(/[\s()-]/g, "");
    if (!input) {
      setProblem({ phone: "Enter your phone number first.", code: "Enter the code first.", password: "Enter your password first." }[step]);
      return;
    }
    if (step === "phone") setPhone(input);
    setProblem(null);
    send.mutate(input);
  };

  const field = { value, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.target.value), error: problem, autoFocus: step !== "phone" };

  return (
    <form onSubmit={handleSubmit} noValidate className="max-w-sm">
      {step === "phone" && (
        <Field
          key="phone"
          {...field}
          label="Phone number of your Telegram account"
          type="tel"
          autoComplete="tel"
          placeholder="+49 151 23456789"
          help="With the country code. Telegram sends a code to your Telegram app."
        />
      )}
      {step === "code" && (
        <Field
          key="code"
          {...field}
          label="Code from Telegram"
          inputMode="numeric"
          autoComplete="one-time-code"
          help={`Telegram sent it to ${phone || "your Telegram app"}. If you use Telegram on another device, look for it there first.`}
        />
      )}
      {step === "password" && (
        <Field
          key="password"
          {...field}
          label="Your Telegram password"
          type="password"
          autoComplete="current-password"
          help="Your account has two-step verification. Fylo passes the password on to Telegram and does not keep it."
        />
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={send.isPending}>
          {{ phone: "Send code", code: "Sign in", password: "Sign in" }[step]}
        </Button>
        {step !== "phone" && (
          <Button
            variant="quiet"
            onClick={() => {
              setAnswer({ authenticated: false, status: "idle" });
              setProblem(null);
              setValue("");
            }}
          >
            Use another number
          </Button>
        )}
      </div>
    </form>
  );
}
