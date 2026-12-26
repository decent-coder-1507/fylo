"use client";

import Link from "next/link";
import { ArrowRight, Moon, Sun } from "lucide-react";
import { useTheme } from "@/app/theme-provider";

const SOURCE_URL = "https://github.com/decent-coder-1507/fylo";

const steps = [
  {
    title: "Send a folder",
    text: "Run one command after a build, on your machine or in CI. Only new and changed files are uploaded, tagged with their project, version and commit.",
  },
  {
    title: "Find it again",
    text: "Browse folders, preview images, PDFs, code and Markdown, or search by name. With an AI key you can also search by meaning and ask questions about a document.",
  },
  {
    title: "Get it back",
    text: "Restore one file or everything. Each file is compared with its checksum before it is saved, so you know you have exactly what you stored.",
  },
];

const questions = [
  {
    question: "Where are my files?",
    answer:
      "In your own Telegram account. Every folder is a private channel that only you can see. A PostgreSQL database on your server remembers which message holds which file, so back that index up as well.",
  },
  {
    question: "Who can read them?",
    answer:
      "You, and anyone who has your Fylo access token or your Telegram account. Files pass through your Fylo server and are stored by Telegram. They are not end-to-end encrypted, so encrypt anything secret before you store it.",
  },
  {
    question: "What does the AI see?",
    answer:
      "Nothing, unless you add a Google Gemini key. With a key, the text of your documents and the questions you ask are sent to Google to make summaries, tags and search results.",
  },
  {
    question: "What are the limits?",
    answer:
      "Files can be up to 2 GB. Telegram does not charge for storage, but it makes no promise about it either, and it can restrict accounts that upload too fast. Keep another copy of anything you can't afford to lose.",
  },
  {
    question: "Can I share a file?",
    answer:
      "Yes. A share link can expire after a set time or a number of downloads. Whoever opens it sees that one file and nothing else.",
  },
];

export default function LandingPage() {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50 transition-colors duration-200">
      <header className="border-b border-zinc-200 dark:border-zinc-800">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/">
            <img
              src="/fylo-complete-logo.png"
              alt="Fylo"
              className="h-12 w-auto -ml-5 object-contain dark:invert dark:hue-rotate-180"
            />
          </Link>
          <div className="flex items-center gap-3">
            <button
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
              className="flex items-center justify-center w-10 h-10 rounded-lg text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
            >
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <Link
              href="/dashboard"
              className="h-10 px-4 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-900 text-sm font-medium flex items-center transition-colors"
            >
              Open Fylo
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6">
        <section className="py-16 sm:py-24 grid gap-12 lg:grid-cols-2 lg:items-center">
          <div className="space-y-6">
            <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.1] text-balance">
              A vault for your builds and project files
            </h1>
            <p className="text-lg text-zinc-600 dark:text-zinc-400 leading-relaxed max-w-prose">
              Fylo runs on your own computer or server and keeps files in your own Telegram account.
              Upload from the command line, find things later, and restore them byte for byte.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/dashboard"
                className="h-12 px-6 rounded-lg bg-zinc-900 hover:bg-zinc-700 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-950 dark:hover:bg-zinc-300 font-medium flex items-center gap-2 transition-colors"
              >
                Open your vault
                <ArrowRight className="w-4 h-4" />
              </Link>
              <a
                href={`${SOURCE_URL}#readme`}
                className="h-12 px-6 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-900 font-medium flex items-center transition-colors"
              >
                Set up your own
              </a>
            </div>
          </div>

          <pre className="rounded-xl bg-zinc-900 text-zinc-300 border border-zinc-800 p-5 text-sm leading-relaxed font-mono overflow-x-auto">
            <code>
              <span className="text-zinc-50">$ fylo sync ./dist --name app-builds</span>
              {"\n✔ Synchronization completed successfully.\n\n"}
              <span className="text-zinc-50">$ fylo doctor --deep</span>
              {"\nChecked 218 file(s): 0 damaged or missing\n\n"}
              <span className="text-zinc-50">$ fylo restore ./dist --name app-builds</span>
              {"\nRestored: 218, failed: 0"}
            </code>
          </pre>
        </section>

        <section className="py-14 border-t border-zinc-200 dark:border-zinc-800 grid gap-10 md:grid-cols-3">
          {steps.map((step) => (
            <div key={step.title} className="space-y-2">
              <h2 className="text-lg font-semibold">{step.title}</h2>
              <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed">{step.text}</p>
            </div>
          ))}
        </section>

        <section className="py-14 border-t border-zinc-200 dark:border-zinc-800">
          <h2 className="text-2xl font-bold tracking-tight mb-8">Before you rely on it</h2>
          <dl className="space-y-8">
            {questions.map(({ question, answer }) => (
              <div key={question} className="grid gap-2 md:grid-cols-3 md:gap-10">
                <dt className="font-semibold">{question}</dt>
                <dd className="md:col-span-2 text-zinc-600 dark:text-zinc-400 leading-relaxed max-w-prose">{answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>

      <footer className="border-t border-zinc-200 dark:border-zinc-800">
        <div className="max-w-5xl mx-auto px-6 py-8 flex flex-col sm:flex-row gap-3 sm:items-center justify-between text-sm text-zinc-600 dark:text-zinc-400">
          <p>Fylo uses the Telegram API. It is not made or endorsed by Telegram.</p>
          <a href={SOURCE_URL} className="hover:text-zinc-900 dark:hover:text-zinc-50 underline underline-offset-4">
            Source code
          </a>
        </div>
      </footer>
    </div>
  );
}
