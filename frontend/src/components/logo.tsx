/** The letters of the logo are navy, which can't be read on a dark page, so there is a second version. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- 11 KB, and next/image would add a request to resize it */}
      <img src="/logo.webp" alt="Fylo" width={340} height={111} className={`w-auto dark:hidden ${className}`} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-dark.webp" alt="Fylo" width={340} height={111} className={`hidden w-auto dark:block ${className}`} />
    </>
  );
}
