import { auth } from "@/lib/auth";
import { ArrowLeftIcon } from "@/components/morrow-icons";
import { getWorkspaceRetentionWindow } from "@/lib/workspace-billing";
import { env } from "cloudflare:workers";
import Link from "next/link";
import { headers } from "next/headers";
import {
  notFound,
  redirect,
} from "next/navigation";

interface SnapshotHistoryProps {
  params: Promise<{
    pageId: string;
  }>;

  searchParams: Promise<{
    page?: string | string[];
  }>;
}

interface MonitoredPageContext {
  id: string;
  workspace_id: string;
  url: string;
  label: string | null;
  status: string;

  competitor_id: string;
  competitor_name: string;
}

interface SnapshotHistoryEntry {
  id: string;
  content_hash: string | null;
  screenshot_object_key: string | null;
  http_status: number | null;
  captured_at: string;

  change_id: string | null;
  change_category: string | null;
  change_significance: string | null;
  change_summary: string | null;
}

const SNAPSHOT_PAGE_SIZE = 25;

function getSearchParam(
  value: string | string[] | undefined
) {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value ?? "";
}

function normalizeDatabaseTimestamp(
  value: string
) {
  if (
    value.endsWith("Z") ||
    /[+-]\d{2}:\d{2}$/.test(value)
  ) {
    return value;
  }

  return `${value.replace(" ", "T")}Z`;
}

function formatDateTime(
  value: string
) {
  const date = new Date(
    normalizeDatabaseTimestamp(value)
  );

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return `${new Intl.DateTimeFormat(
    "en-GB",
    {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }
  ).format(date)} UTC`;
}

function getSignificanceClasses(
  significance: string
) {
  switch (significance) {
    case "major":
      return "border-destructive-border bg-destructive-bg text-destructive";

    case "moderate":
      return "border-warning-border bg-warning-bg text-warning";

    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

function getHttpStatusClasses(
  status: number | null
) {
  if (
    status !== null &&
    status >= 200 &&
    status < 300
  ) {
    return "border-success-border bg-success-bg text-success";
  }

  if (
    status !== null &&
    status >= 400
  ) {
    return "border-destructive-border bg-destructive-bg text-destructive";
  }

  return "border-border bg-muted text-muted-foreground";
}

export default async function SnapshotHistory({
  params,
  searchParams,
}: SnapshotHistoryProps) {
  const session =
    await auth.api.getSession({
      headers: await headers(),
    });

  if (!session) {
    redirect("/login");
  }

  const { pageId } = await params;
  const query = await searchParams;

  const requestedPageValue =
    getSearchParam(
      query.page
    ).trim();

  const requestedPage =
    /^\d+$/.test(
      requestedPageValue
    )
      ? Number(
          requestedPageValue
        )
      : 1;

  const page =
    Number.isSafeInteger(
      requestedPage
    ) &&
    requestedPage > 0
      ? requestedPage
      : 1;

  const monitoredPage =
    await env.DB.prepare(
      `
        SELECT
          monitored_pages.id,
          competitors.workspace_id,
          monitored_pages.url,
          monitored_pages.label,
          monitored_pages.status,

          competitors.id
            AS competitor_id,

          competitors.name
            AS competitor_name

        FROM monitored_pages

        INNER JOIN competitors
          ON competitors.id =
             monitored_pages.competitor_id

        WHERE monitored_pages.id = ?

          AND EXISTS (
            SELECT 1

            FROM workspace_members

            WHERE workspace_members.workspace_id =
                  competitors.workspace_id

              AND workspace_members.user_id = ?
          )

        LIMIT 1
      `
    )
      .bind(
        pageId,
        session.user.id
      )
      .first<MonitoredPageContext>();

  if (!monitoredPage) {
    notFound();
  }

  const retentionWindow =
    await getWorkspaceRetentionWindow(
      env.DB,
      monitoredPage.workspace_id
    );

  const monitoredPageId =
    monitoredPage.id;

  const countResult =
    await env.DB.prepare(
      `
        SELECT
          COUNT(*) AS total

        FROM snapshots

        WHERE snapshots.monitored_page_id = ?
          AND datetime(snapshots.captured_at) >= datetime(?)
      `
    )
      .bind(
        monitoredPageId,
        retentionWindow.cutoffIso
      )
      .first<{
        total: number;
      }>();

  const totalSnapshots =
    Number(
      countResult?.total ?? 0
    );

  const totalPages =
    Math.max(
      1,
      Math.ceil(
        totalSnapshots /
          SNAPSHOT_PAGE_SIZE
      )
    );

  const currentPage =
    Math.min(
      page,
      totalPages
    );

  const offset =
    (currentPage - 1) *
    SNAPSHOT_PAGE_SIZE;

  const {
    results: snapshots,
  } = await env.DB.prepare(
    `
      SELECT
        snapshots.id,
        snapshots.content_hash,
        snapshots.screenshot_object_key,
        snapshots.http_status,
        snapshots.captured_at,

        changes.id
          AS change_id,

        changes.category
          AS change_category,

        changes.significance
          AS change_significance,

        changes.summary
          AS change_summary

      FROM snapshots

      LEFT JOIN changes
        ON changes.current_snapshot_id =
           snapshots.id

        AND changes.monitored_page_id =
            snapshots.monitored_page_id

      WHERE snapshots.monitored_page_id = ?
        AND datetime(snapshots.captured_at) >= datetime(?)

      ORDER BY
        datetime(
          snapshots.captured_at
        ) DESC,
        snapshots.id DESC

      LIMIT ?
      OFFSET ?
    `
  )
    .bind(
      monitoredPageId,
      retentionWindow.cutoffIso,
      SNAPSHOT_PAGE_SIZE,
      offset
    )
    .all<SnapshotHistoryEntry>();

  function getPageUrl(
    targetPage: number
  ) {
    if (targetPage <= 1) {
      return `/dashboard/pages/${monitoredPageId}/snapshots`;
    }

    return `/dashboard/pages/${monitoredPageId}/snapshots?page=${targetPage}`;
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <nav className="mb-6">
          <Link
            href={`/dashboard/pages/${monitoredPageId}/history`}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg pr-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
          >
            <ArrowLeftIcon />

            <span>
              Change history
            </span>
          </Link>
        </nav>

        <header className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
          <div className="px-5 py-6 sm:px-7 sm:py-8 lg:px-9">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <div className="text-xs font-semibold uppercase tracking-[0.14em] text-primary-text">
                  Snapshot history
                </div>

                <h1 className="mt-2 break-words text-3xl font-semibold tracking-[-0.035em] text-foreground sm:text-4xl">
                  {monitoredPage.label ||
                    "Monitored page"}
                </h1>

                <a
                  href={monitoredPage.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-3 block max-w-3xl break-all text-sm text-muted-foreground transition-colors hover:text-primary-text"
                >
                  {monitoredPage.url}
                </a>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
                    {
                      monitoredPage.competitor_name
                    }
                  </span>

                  <span
                    className={
                      monitoredPage.status ===
                      "active"
                        ? "rounded-full border border-success-border bg-success-bg px-2.5 py-1 text-xs font-medium text-success"
                        : "rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
                    }
                  >
                    {monitoredPage.status ===
                    "active"
                      ? "Monitoring active"
                      : "Monitoring paused"}
                  </span>
                </div>
              </div>

              <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                <Link
                  href={`/dashboard/pages/${monitoredPageId}/history`}
                  className="inline-flex min-h-10 items-center justify-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                >
                  Change history
                </Link>

                <Link
                  href={`/dashboard/competitors/${monitoredPage.competitor_id}`}
                  className="inline-flex min-h-10 items-center justify-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                >
                  Competitor profile
                </Link>
              </div>
            </div>
          </div>

          <div className="border-t border-border px-5 py-5 sm:px-7">
            <div className="text-xs font-medium text-muted-foreground">
              Retained snapshots ({retentionWindow.entitlements.planName} · {retentionWindow.retentionDays}-day retention)
            </div>

            <div className="workspace-metric-value">
              {totalSnapshots}
            </div>
          </div>
        </header>

        <section className="py-8 sm:py-10">
          <div className="mb-6">
            <h2 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
              Captures
            </h2>

            <p className="mt-2 text-sm text-muted-foreground">
              {totalSnapshots === 0 ? (
                "No retained snapshots"
              ) : (
                <>
                  Showing{" "}
                  {offset + 1}–
                  {Math.min(
                    offset +
                      snapshots.length,
                    totalSnapshots
                  )}{" "}
                  of {totalSnapshots}
                </>
              )}
            </p>
          </div>

          {snapshots.length === 0 ? (
            <div className="rounded-2xl border border-border bg-card px-5 py-8 shadow-sm sm:px-6">
              <h3 className="text-base font-semibold text-foreground">
                No saved copies yet
              </h3>

              <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                No captures have been
                retained for this page yet.
              </p>
            </div>
          ) : (
            <div className="workspace-list space-y-4">
              {snapshots.map(
                (snapshot) => {
                  const hasChange =
                    Boolean(
                      snapshot.change_id
                    );

                  const hasScreenshot =
                    Boolean(
                      snapshot.screenshot_object_key
                    );

                  return (
                    <article
                      key={snapshot.id}
                      className="workspace-capture-record min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-sm"
                    >
                      <div className="p-5 sm:p-6">
                        <div className="flex min-w-0 flex-col justify-between gap-4 sm:flex-row sm:items-start">
                          <div className="min-w-0"><time className="mt-3 block text-sm font-medium text-foreground">
                              {formatDateTime(
                                snapshot.captured_at
                              )}
                            </time>
<div className="flex flex-wrap items-center gap-2">
                              <span
                                className={
                                  hasChange
                                    ? "rounded-full border border-border bg-primary-subtle px-2.5 py-1 text-xs font-medium text-primary-text"
                                    : "rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
                                }
                              >
                                {hasChange
                                  ? "Meaningful change detected"
                                  : "No meaningful change recorded"}
                              </span>

                              <span
                                className={`rounded-full border px-2.5 py-1 text-xs font-medium ${getHttpStatusClasses(
                                  snapshot.http_status
                                )}`}
                              >
                                HTTP{" "}
                                {snapshot.http_status ??
                                  "unknown"}
                              </span>
                            </div></div>

                          {hasScreenshot ? (
                            <a
                              href={`/api/snapshots/${encodeURIComponent(
                                snapshot.id
                              )}/screenshot`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                            >
                              Open full capture
                            </a>
                          ) : (
                            <span className="inline-flex min-h-10 shrink-0 items-center text-sm text-muted-foreground">
                              Capture unavailable
                            </span>
                          )}
                        </div>



                        {hasChange &&
                        snapshot.change_id ? (
                          <div className="mt-5 rounded-xl border border-border bg-primary-subtle p-4 sm:p-5">
                            <div className="flex flex-wrap items-center gap-2">
                              {snapshot.change_category ? (
                                <span className="rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium capitalize text-primary-text">
                                  {
                                    snapshot.change_category
                                  }
                                </span>
                              ) : null}

                              {snapshot.change_significance ? (
                                <span
                                  className={`rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${getSignificanceClasses(
                                    snapshot.change_significance
                                  )}`}
                                >
                                  {
                                    snapshot.change_significance
                                  }
                                </span>
                              ) : null}
                            </div>

                            <h3 className="mt-3 break-words text-sm font-semibold leading-6 text-foreground">
                              {snapshot.change_summary ||
                                "Meaningful change detected."}
                            </h3>

                            <Link
                              href={`/dashboard/changes/${snapshot.change_id}`}
                              className="mt-3 inline-flex min-h-10 items-center text-sm font-medium text-primary-text transition-colors hover:underline"
                            >
                              View change details
                            </Link>
                          </div>
                        ) : null}<details className="workspace-snapshot-meta workspace-secondary-disclosure"><summary><span>Content hash</span><span>Snapshot ID</span></summary><div className="mt-5 grid min-w-0 gap-4 border-t border-border pt-5 md:grid-cols-2">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-muted-foreground">
                              Content hash
                            </div>

                            <div className="mt-2 max-w-full break-all font-mono text-xs leading-5 text-foreground">
                              {snapshot.content_hash ||
                                "Unavailable"}
                            </div>
                          </div>

                          <div className="min-w-0">
                            <div className="text-xs font-medium text-muted-foreground">
                              Snapshot ID
                            </div>

                            <div className="mt-2 max-w-full break-all font-mono text-xs leading-5 text-foreground">
                              {snapshot.id}
                            </div>
                          </div>
                        </div></details>
                      </div>
                    </article>
                  );
                }
              )}
            </div>
          )}

          {totalPages > 1 ? (
            <nav
              aria-label="Snapshot history pagination"
              className="mt-6 flex flex-col gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-sm text-muted-foreground">
                Page {currentPage} of{" "}
                {totalPages}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {currentPage > 1 ? (
                  <Link
                    href={getPageUrl(
                      currentPage - 1
                    )}
                    className="inline-flex min-h-10 items-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted"
                  >
                    Previous
                  </Link>
                ) : null}

                {currentPage <
                totalPages ? (
                  <Link
                    href={getPageUrl(
                      currentPage + 1
                    )}
                    className="inline-flex min-h-10 items-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted"
                  >
                    Next
                  </Link>
                ) : null}
              </div>
            </nav>
          ) : null}
        </section>
      </div>
    </main>
  );
}
