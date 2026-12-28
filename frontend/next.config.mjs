// Not TypeScript, so the built app also runs without its development packages

// The project's own website has no Fylo server behind it, so it only shows the front page
const isWebsite = process.env.VERCEL_PROJECT_PRODUCTION_URL === "fylo-vert-six.vercel.app";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactCompiler: true,
  env: { NEXT_PUBLIC_WEBSITE_ONLY: isWebsite ? "1" : "" },
  redirects: async () =>
    isWebsite
      ? [{ source: "/:page(dashboard|files|folders|search|settings|shares)/:rest*", destination: "/", permanent: false }]
      : [],
};

export default nextConfig;
