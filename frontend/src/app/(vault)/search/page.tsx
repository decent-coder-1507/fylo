import { Suspense } from "react";
import SearchView from "@/components/search/search-view";

export default function SearchPage() {
  // The address holds the search, and it is only known in the browser
  return (
    <Suspense>
      <SearchView />
    </Suspense>
  );
}
