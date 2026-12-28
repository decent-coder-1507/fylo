"use client";

import Link from "next/link";
import { ArrowRight, Moon, Sun } from "lucide-react";
import { Logo } from "@/components/logo";
import { setTheme, useTheme } from "@/lib/theme";

const SOURCE_URL = "https://github.com/decent-coder-1507/fylo";
const SETUP_URL = `${SOURCE_URL}#getting-started`;
const isWebsiteOnly = Boolean(process.env.NEXT_PUBLIC_WEBSITE_ONLY);

const steps = [
  {
    title: "Send a folder",
    text: "Run one command after a build, on your machine or in CI. Only new and changed files are uploaded, together with the project, version and commit they belong to.",
  },
  {
    title: "Find it again",
    text: "Browse folders, preview images, PDFs, code and Markdown, or search by name, project or version. With an AI key you can also search by content and ask questions about a document.",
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
      "In your own Telegram account. Every folder is a private channel that only you can see, and files outside a folder go to your Saved Messages. A PostgreSQL database on your server remembers which message holds which file, so back that index up as well.",
  },
  {
    question: "Who can read them?",
    answer:
      "You, and anyone who has your Fylo access token or your Telegram account. Files pass through your Fylo server and are stored by Telegram. They are not end-to-end encrypted, so encrypt anything secret before you store it.",
  },
  {
    question: "What does the AI see?",
    answer:
      "Nothing, unless you add a Google Gemini key. With a key, the names and the text of your files and the questions you ask are sent to Google to make summaries, tags and search results.",
  },
  {
    question: "What are the limits?",
    answer:
      "Files can be up to 2 GB. Telegram does not charge for storage, but it makes no promise about it either, and it can restrict accounts that upload too fast. Keep another copy of anything you can't afford to lose.",
  },
  {
    question: "Can I share a file?",
    answer:
      "Yes. A share link ends after a time you choose, and after a number of downloads if you want. You can turn it off at any moment. Whoever opens it sees that one file and nothing else.",
  },
];

export default function LandingPage() {
  const { isDark } = useTheme();

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/">
            <Logo className="h-9" />
          </Link>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setTheme(isDark ? "light" : "dark")}
              aria-label={isDark ? "Use light theme" : "Use dark theme"}
              className="flex items-center justify-center w-10 h-10 rounded-control text-ink-2 hover:bg-sunken transition-colors"
            >
              {isDark ? <Sun aria-hidden className="w-4 h-4" /> : <Moon aria-hidden className="w-4 h-4" />}
            </button>
            <Link
              href={isWebsiteOnly ? SOURCE_URL : "/dashboard"}
              className="h-10 px-4 rounded-control border border-edge hover:bg-sunken text-sm font-medium flex items-center transition-colors"
            >
              {isWebsiteOnly ? "GitHub" : "Open Fylo"}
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
            <p className="text-lg text-ink-2 leading-relaxed max-w-prose">
              Fylo runs on your own computer or server and keeps files in your own Telegram account.
              Upload from the command line, find things later, and restore them byte for byte.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                href={isWebsiteOnly ? SETUP_URL : "/dashboard"}
                className="h-12 px-6 rounded-control bg-ink hover:bg-ink-2 text-bg font-medium flex items-center gap-2 transition-colors"
              >
                {isWebsiteOnly ? "Set up your own" : "Open your vault"}
                <ArrowRight aria-hidden className="w-4 h-4" />
              </Link>
              {!isWebsiteOnly && (
                <a
                  href={SETUP_URL}
                  className="h-12 px-6 rounded-control border border-edge hover:bg-sunken font-medium flex items-center transition-colors"
                >
                  Set up your own
                </a>
              )}
            </div>
          </div>

          <pre className="rounded-panel bg-surface text-ink-2 border border-line p-5 text-sm leading-relaxed font-mono whitespace-pre-wrap wrap-anywhere">
            <code>
              <span className="text-ink">$ fylo sync ./dist --name app-builds</span>
              {'\n✔ "app-builds" is up to date: 218 uploaded, 0 deleted, 0 unchanged.\n\n'}
              <span className="text-ink">$ fylo doctor --deep</span>
              {"\nChecked 218 file(s): 0 damaged or missing, 0 stored compressed, 0 repaired.\n\n"}
              <span className="text-ink">$ fylo restore ./restored --name app-builds</span>
              {"\nRestored: 218, already up to date: 0, failed: 0\n✔ Restore complete."}
            </code>
          </pre>
        </section>

        <section className="py-14 border-t border-line grid gap-10 md:grid-cols-3">
          {steps.map((step) => (
            <div key={step.title} className="space-y-2">
              <h2 className="text-lg font-semibold">{step.title}</h2>
              <p className="text-ink-2 leading-relaxed">{step.text}</p>
            </div>
          ))}
        </section>

        <section className="py-14 border-t border-line">
          <h2 className="text-2xl font-bold tracking-tight mb-8">Before you rely on it</h2>
          <dl className="space-y-8">
            {questions.map(({ question, answer }) => (
              <div key={question} className="grid gap-2 md:grid-cols-3 md:gap-10">
                <dt className="font-semibold">{question}</dt>
                <dd className="md:col-span-2 text-ink-2 leading-relaxed max-w-prose">{answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="max-w-5xl mx-auto px-6 py-8 flex flex-col sm:flex-row gap-3 sm:items-center justify-between text-sm text-ink-2">
          <p>Fylo uses the Telegram API. It is not made or endorsed by Telegram.</p>
          <a href={SOURCE_URL} className="hover:text-ink underline underline-offset-4">
            Source code
          </a>
        </div>
      </footer>
    </div>
  );
}
