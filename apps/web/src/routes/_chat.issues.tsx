import { createFileRoute } from "@tanstack/react-router";

import { HaloLinearIssuesPage } from "../components/issue/HaloLinearIssuesPage.halo";
import { issuesSearchFromUrl } from "../components/issue/issuesSearch.logic";

export const Route = createFileRoute("/_chat/issues")({
  validateSearch: issuesSearchFromUrl,
  component: HaloLinearIssuesPage,
});
