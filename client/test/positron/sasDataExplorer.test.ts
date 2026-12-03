// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { expect } from "chai";
import sinon from "sinon";

import {
  SasDataExplorer,
  computeHistogramBins,
} from "../../src/positron/sasDataExplorer";
import { SasClient } from "../../src/positron/sasClient";
import type { ProfileStatsRequest } from "../../src/positron/sasClient";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SAMPLE_COLUMNS = [
  { name: "NAME", type: "char", length: 20 },
  { name: "AGE",  type: "num",  length: 8  },
  { name: "HEIGHT", type: "num", length: 8 },
];

function makeClient(overrides: Partial<SasClient> = {}): SasClient {
  const client = {
    getLibraryList: sinon.stub().resolves([]),
    getLibraryMembers: sinon.stub().resolves([]),
    getDatasetColumns: sinon.stub().resolves(SAMPLE_COLUMNS),
    getDatasetRowCount: sinon.stub().resolves(100),
    getDatasetRows: sinon.stub().resolves([]),
    openDataset: sinon.stub().resolves({
      memtype: "DATA",
      columns: SAMPLE_COLUMNS,
      rowCount: 100,
      stamp: "2000000000|100|3",
      rows: [],
      rowColumns: 0,
    }),
    materializeDataset: materializeFake(50),
    deleteWorkTables: sinon.stub().resolves(),
    getColumnNullCounts: sinon.stub().resolves([0, 3, 0]),
    getColumnSummaryStats: sinon.stub().resolves([
      { minValue: 1, maxValue: 90, meanValue: 45, medianValue: 44, stdevValue: 10 },
      { minValue: 100, maxValue: 200, meanValue: 150, medianValue: 148, stdevValue: 20 },
    ]),
    getColumnStringStats: sinon.stub().resolves([]),
    getColumnFrequencyTables: sinon.stub().resolves([]),
    getColumnBinningStats: sinon.stub().resolves([]),
    getColumnHistogramCounts: sinon.stub().resolves([]),
    clearColumnCache: sinon.stub(),
    ...overrides,
  } as unknown as SasClient;
  // The combined profile query delegates to the single ones, so tests can
  // stub and inspect those.
  if (!overrides.getColumnProfileStats) {
    Object.assign(client, {
      getColumnProfileStats: sinon.stub().callsFake(
        async (lib: string, mem: string, request: ProfileStatsRequest, where?: string) => ({
          nullCounts: await client.getColumnNullCounts(lib, mem, request.nullCounts, where),
          numericStats: await client.getColumnSummaryStats(lib, mem, request.numericStats, where),
          stringStats: await client.getColumnStringStats(lib, mem, request.stringStats, where),
          frequencyTables: await client.getColumnFrequencyTables(
            lib, mem, request.frequencyTables, where,
          ),
          binning: await client.getColumnBinningStats(lib, mem, request.binning, where),
        }),
      ),
    });
  }
  return client;
}

/** `count` rows of SAMPLE_COLUMNS, as getDatasetRows returns them, from row `start`. */
function sampleRows(start: number, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `|N${start + i}|${start + i}|1.5`);
}

/**
 * A materializeDataset stub for a view of `total` rows, returning the rows
 * the read asks for as sampleRows.
 */
function materializeFake(total: number): sinon.SinonStub {
  return sinon.stub().callsFake(
    async (
      _lib, _mem, _table, _where, _orderBy, _drop,
      read?: { columns: string[]; start: number; count: number },
    ) => ({
      rows: total,
      data: read ? sampleRows(read.start, Math.max(0, Math.min(read.count, total - read.start))) : [],
    }),
  );
}

let msgCounter = 0;

function sendRpc(
  explorer: SasDataExplorer,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const msgId = `msg-${++msgCounter}`;
    const sub = explorer.onDidEmitData((e) => {
      sub.dispose();
      resolve((e as { data: Record<string, unknown> }).data);
    });
    explorer.sendMessage(msgId, { method, params });
  });
}

function sendRpcForEvent(
  explorer: SasDataExplorer,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const msgId = `msg-${++msgCounter}`;
    const sub = explorer.onDidEmitEvent((e) => {
      sub.dispose();
      resolve(e as Record<string, unknown>);
    });
    explorer.sendMessage(msgId, { method, params });
  });
}

/** Build a RowFilter in the correct protocol shape (column_schema nested). */
function makeFilter(
  colIdx: number,
  filterType: string,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    filter_type: filterType,
    column_schema: { column_index: colIdx },
    ...(params ? { params } : {}),
  };
}

// ─── get_state ────────────────────────────────────────────────────────────────

describe("SasDataExplorer.get_state", () => {
  it("returns table shape and supported features", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "get_state") as { result: Record<string, unknown> };
    const shape = result.table_shape as Record<string, unknown>;
    expect(shape.num_rows).to.equal(100);
    expect(shape.num_columns).to.equal(3);
    expect(result.display_name).to.equal("WORK.CLASS");
  });

  it("reports its title as the display name", async () => {
    const explorer = new SasDataExplorer(makeClient(), "_XPT1", "ADSL", "adsl.xpt: ADSL");
    const { result } = await sendRpc(explorer, "get_state") as { result: Record<string, unknown> };
    expect(result.display_name).to.equal("adsl.xpt: ADSL");
  });

  it("advertises column profile types as {profile_type, support_status} objects", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "get_state") as { result: Record<string, unknown> };
    const features = result.supported_features as Record<string, Record<string, unknown>>;
    const types = features.get_column_profiles.supported_types as Array<Record<string, unknown>>;
    expect(types.map((t) => t.profile_type)).to.have.members([
      "null_count", "summary_stats", "small_histogram", "large_histogram",
      "small_frequency_table", "large_frequency_table",
    ]);
    expect(types.every((t) => t.support_status === "supported")).to.be.true;
  });

  it("reports unfiltered and filtered counts separately when filters are active", async () => {
    // The filtered count comes from a count with the WHERE clause (50); the
    // view table is only built when rows are read.
    const rowCount = sinon.stub();
    rowCount.resolves(100);
    rowCount.withArgs("WORK", "CLASS", sinon.match.string).resolves(50);
    const client = makeClient({ getDatasetRowCount: rowCount });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    await sendRpc(explorer, "set_row_filters", {
      filters: [makeFilter(1, "compare", { op: ">", value: 10 })],
    });

    const { result } = await sendRpc(explorer, "get_state") as { result: Record<string, unknown> };
    const filtered = result.table_shape as Record<string, unknown>;
    const unfiltered = result.table_unfiltered_shape as Record<string, unknown>;
    expect(filtered.num_rows).to.equal(50);
    expect(unfiltered.num_rows).to.equal(100);
    // The filtered count is read once for both get_state calls.
    expect(client.materializeDataset).to.have.property("callCount", 0);
    expect(rowCount.withArgs("WORK", "CLASS", sinon.match.string).callCount).to.equal(1);
  });
});

// ─── get_schema ───────────────────────────────────────────────────────────────

describe("SasDataExplorer.get_schema", () => {
  it("returns all columns when no indices are specified", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "get_schema") as { result: Record<string, unknown> };
    const cols = result.columns as Array<Record<string, unknown>>;
    expect(cols).to.have.length(3);
    expect(cols[0].column_name).to.equal("NAME");
    expect(cols[0].type_display).to.equal("string"); // char → string
    expect(cols[1].column_name).to.equal("AGE");
    expect(cols[1].type_display).to.equal("floating"); // num → floating
  });

  it("returns only requested column indices", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "get_schema", {
      column_indices: [0, 2],
    }) as { result: Record<string, unknown> };
    const cols = result.columns as Array<Record<string, unknown>>;
    expect(cols).to.have.length(2);
    expect(cols[0].column_name).to.equal("NAME");
    expect(cols[1].column_name).to.equal("HEIGHT");
  });

  it("ignores out-of-bounds indices", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "get_schema", {
      column_indices: [0, 99],
    }) as { result: Record<string, unknown> };
    const cols = result.columns as Array<Record<string, unknown>>;
    expect(cols).to.have.length(1);
  });
});

// ─── set_sort_columns ─────────────────────────────────────────────────────────

describe("SasDataExplorer.set_sort_columns", () => {
  it("stores sort keys and returns updated state", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const { result } = await sendRpc(explorer, "set_sort_columns", {
      sort_keys: [
        { column_index: 1, ascending: false },
        { column_index: 0, ascending: true },
      ],
    }) as { result: Record<string, unknown> };
    const keys = result.sort_keys as Array<Record<string, unknown>>;
    expect(keys).to.have.length(2);
    expect(keys[0].column_index).to.equal(1);
    expect(keys[0].ascending).to.equal(false);
  });

  it("builds the view and reads the first page in one job, later pages from the view", async () => {
    const getRows = sinon.stub().callsFake(
      async (_lib, _mem, _cols, start: number, n: number) =>
        sampleRows(start, Math.max(0, Math.min(n, 1000 - start))),
    );
    const materialize = materializeFake(1000);
    const client = makeClient({
      getDatasetRowCount: sinon.stub().resolves(1000),
      getDatasetRows: getRows,
      materializeDataset: materialize,
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    await sendRpc(explorer, "set_sort_columns", {
      sort_keys: [{ column_index: 1, ascending: true }],
    });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 0, last_index: 4 } }],
    });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 500, last_index: 504 } }],
    });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 900, last_index: 904 } }],
    });

    // The view is built once, and the job that builds it returns the first page.
    expect(materialize.callCount).to.equal(1);
    const [lib, mem, table, where, orderBy, drop, read] = materialize.firstCall.args;
    expect([lib, mem, where, orderBy, drop]).to.deep.equal([
      "WORK", "CLASS", undefined, "AGE asc", [],
    ]);
    expect(table).to.match(/^_SASDV\d+$/);
    // Nothing is cached after a sort, so the first read takes all columns.
    expect(read).to.deep.equal({ columns: ["NAME", "AGE", "HEIGHT"], start: 0, count: 50 });
    // Later pages are read from the view without sorting again.
    expect(getRows.callCount).to.equal(2);
    for (const call of getRows.getCalls()) {
      expect(call.args.slice(0, 2)).to.deep.equal(["WORK", table]);
      expect(call.args[5]).to.be.undefined;
      expect(call.args[6]).to.be.undefined;
    }
  });

  it("shows the sorted first page from the job that builds the view", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    await sendRpc(explorer, "set_sort_columns", {
      sort_keys: [{ column_index: 1, ascending: false }],
    });
    const { result } = (await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 0, last_index: 1 } }],
    })) as { result: { columns: unknown[][] } };
    expect(result.columns[0]).to.deep.equal(["N0", "N1"]);
  });

  it("waits for a view being built instead of sorting again", async () => {
    let finish: (v: { rows: number; data: string[] }) => void = () => undefined;
    const materialize = sinon.stub().returns(new Promise((r) => (finish = r)));
    const getRows = sinon.stub().callsFake(
      async (_lib, _mem, _cols, start: number, n: number) => sampleRows(start, n),
    );
    const client = makeClient({
      getDatasetRowCount: sinon.stub().resolves(1000),
      getDatasetRows: getRows,
      materializeDataset: materialize,
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await sendRpc(explorer, "set_sort_columns", {
      sort_keys: [{ column_index: 1, ascending: false }],
    });
    const first = sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 1, spec: { first_index: 0, last_index: 1 } }],
    });
    const second = sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 1, spec: { first_index: 400, last_index: 401 } }],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(getRows.callCount).to.equal(0);
    finish({ rows: 1000, data: sampleRows(0, 200) });
    await Promise.all([first, second]);
    expect(materialize.callCount).to.equal(1);
    expect(getRows.callCount).to.equal(1);
    expect(getRows.firstCall.args[1]).to.match(/^_SASDV\d+$/);
  });

  it("keeps reading from the dataset when the view can't be built", async () => {
    const getRows = sinon.stub().callsFake(
      async (_lib, _mem, _cols, start: number, n: number) => sampleRows(start, n),
    );
    const materialize = sinon.stub().rejects(new Error("no space"));
    const client = makeClient({
      getDatasetRowCount: sinon.stub().resolves(1000),
      getDatasetRows: getRows,
      materializeDataset: materialize,
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    await sendRpc(explorer, "set_sort_columns", { sort_keys: [{ column_index: 1, ascending: true }] });
    for (const first of [0, 400, 800]) {
      await sendRpc(explorer, "get_data_values", {
        columns: [{ column_index: 1, spec: { first_index: first, last_index: first } }],
      });
    }
    // One failed attempt, not one per page; every page, the first included,
    // is sorted by its own query.
    expect(materialize.callCount).to.equal(1);
    expect(getRows.callCount).to.equal(3);
    expect(getRows.getCalls().every(
      (c) => c.args[0] === "WORK" && c.args[1] === "CLASS" && c.args[6] === "AGE asc",
    )).to.be.true;
  });

  it("deletes the old view when the sort changes", async () => {
    const materialize = materializeFake(100);
    const getRows = sinon.stub().callsFake(
      async (_lib, _mem, _cols, start: number, n: number) =>
        sampleRows(start, Math.max(0, Math.min(n, 100 - start))),
    );
    const client = makeClient({ materializeDataset: materialize, getDatasetRows: getRows });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    const page = { columns: [{ column_index: 0, spec: { first_index: 0, last_index: 4 } }] };

    await sendRpc(explorer, "set_sort_columns", { sort_keys: [{ column_index: 1, ascending: true }] });
    await sendRpc(explorer, "get_data_values", page);
    await sendRpc(explorer, "set_sort_columns", { sort_keys: [{ column_index: 1, ascending: false }] });
    await sendRpc(explorer, "get_data_values", page);

    expect(materialize.callCount).to.equal(2);
    const first = materialize.firstCall.args[2];
    expect(materialize.secondCall.args[4]).to.equal("AGE desc");
    expect(materialize.secondCall.args[5]).to.deep.equal([first]);
  });
});

// ─── set_row_filters / buildWhereClause ───────────────────────────────────────

describe("SasDataExplorer filter → WHERE clause", () => {
  async function getWhereClause(
    filter: Record<string, unknown>,
  ): Promise<string | undefined> {
    const getRows = sinon.stub().resolves([]);
    const client = makeClient({ getDatasetRows: getRows });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    await sendRpc(explorer, "set_row_filters", { filters: [filter] });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 0, last_index: 0 } }],
    });

    // The filter goes into the view the rows are read from.
    const materialize = client.materializeDataset as sinon.SinonStub;
    return materialize.firstCall?.args[3] as string | undefined;
  }

  it("compare: numeric >", async () => {
    expect(await getWhereClause(makeFilter(1, "compare", { op: ">", value: 18 })))
      .to.equal("AGE > 18");
  });

  it("compare: string =", async () => {
    expect(await getWhereClause(makeFilter(0, "compare", { op: "=", value: "Alice" })))
      .to.equal("NAME = 'Alice'");
  });

  it("between: numeric", async () => {
    expect(await getWhereClause(makeFilter(1, "between", { left_value: 10, right_value: 20 })))
      .to.equal("AGE between 10 and 20");
  });

  it("not_between", async () => {
    expect(await getWhereClause(makeFilter(1, "not_between", { left_value: 10, right_value: 20 })))
      .to.equal("AGE not between 10 and 20");
  });

  it("is_null", async () => {
    expect(await getWhereClause(makeFilter(1, "is_null")))
      .to.equal("missing(AGE)");
  });

  it("not_null", async () => {
    expect(await getWhereClause(makeFilter(1, "not_null")))
      .to.equal("not missing(AGE)");
  });

  it("is_empty (char column)", async () => {
    expect(await getWhereClause(makeFilter(0, "is_empty")))
      .to.equal("NAME = ''");
  });

  it("not_empty (char column)", async () => {
    expect(await getWhereClause(makeFilter(0, "not_empty")))
      .to.equal("NAME ne ''");
  });

  it("is_true / is_false (numeric)", async () => {
    expect(await getWhereClause(makeFilter(1, "is_true"))).to.equal("AGE = 1");
    expect(await getWhereClause(makeFilter(1, "is_false"))).to.equal("AGE = 0");
  });

  it("search: contains (case-insensitive)", async () => {
    expect(await getWhereClause(makeFilter(0, "search",
      { term: "alice", search_type: "contains", case_sensitive: false })))
      .to.equal("upcase(NAME) contains 'ALICE'");
  });

  it("search: starts_with", async () => {
    expect(await getWhereClause(makeFilter(0, "search",
      { term: "Al", search_type: "starts_with", case_sensitive: true })))
      .to.equal("NAME like 'Al%' escape '\\'");
  });

  it("search: ends_with", async () => {
    expect(await getWhereClause(makeFilter(0, "search",
      { term: "ice", search_type: "ends_with", case_sensitive: true })))
      .to.equal("NAME like '%ice' escape '\\'");
  });

  it("search: regex_match", async () => {
    expect(await getWhereClause(makeFilter(0, "search",
      { term: "^Al", search_type: "regex_match", case_sensitive: true })))
      .to.equal("prxmatch('/^Al/', NAME) > 0");
  });

  it("set_membership: inclusive", async () => {
    expect(await getWhereClause(makeFilter(1, "set_membership",
      { values: [1, 2, 3], inclusive: true })))
      .to.equal("AGE in (1, 2, 3)");
  });

  it("set_membership: exclusive", async () => {
    expect(await getWhereClause(makeFilter(1, "set_membership",
      { values: [99], inclusive: false })))
      .to.equal("AGE not in (99)");
  });

  it("ignores a filter with invalid op (SQL injection guard)", async () => {
    const getRows = sinon.stub().resolves([]);
    const client = makeClient({ getDatasetRows: getRows });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await sendRpc(explorer, "set_row_filters", {
      filters: [makeFilter(1, "compare", { op: "DROP TABLE", value: 1 })],
    });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 0, last_index: 0 } }],
    });
    expect(getRows.firstCall.args[5]).to.be.undefined;
  });

  it("chains multiple filters with AND", async () => {
    const getRows = sinon.stub().resolves([]);
    const client = makeClient({ getDatasetRows: getRows });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await sendRpc(explorer, "set_row_filters", {
      filters: [
        makeFilter(1, "compare", { op: ">", value: 10 }),
        makeFilter(2, "compare", { op: "<", value: 200 }),
      ],
    });
    await sendRpc(explorer, "get_data_values", {
      columns: [{ column_index: 0, spec: { first_index: 0, last_index: 0 } }],
    });
    const where: string = (client.materializeDataset as sinon.SinonStub).firstCall.args[3];
    expect(where).to.include("AGE > 10");
    expect(where).to.include("HEIGHT < 200");
    expect(where).to.include("and");
  });
});

// ─── get_column_profiles ──────────────────────────────────────────────────────

describe("SasDataExplorer.get_column_profiles", () => {
  it("runs the profile queries as one background job, then the histogram counts", async () => {
    const client = makeClient({
      getColumnBinningStats: sinon.stub().resolves([{ n: 5, min: 1, max: 9, q1: 2, q3: 7, nonInteger: 0 }]),
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-seq",
      profiles: [
        { column_index: 0, profiles: [{ profile_type: "null_count" }, { profile_type: "small_frequency_table", params: { limit: 8 } }] },
        { column_index: 1, profiles: [{ profile_type: "summary_stats" }, { profile_type: "small_histogram", params: { num_bins: 80 } }] },
      ],
    });
    const combined = client.getColumnProfileStats as sinon.SinonStub;
    expect(combined.callCount).to.equal(1);
    expect(combined.firstCall.args[2]).to.deep.equal({
      nullCounts: ["NAME"],
      numericStats: ["AGE"],
      stringStats: [],
      frequencyTables: [{ column: "NAME", limit: 8 }],
      binning: ["AGE"],
    });
    const counts = client.getColumnHistogramCounts as sinon.SinonStub;
    expect(counts.callCount).to.equal(1);
    expect(counts.firstCall.args[4]).to.equal("background");
  });

  it("fires return_column_profiles event with null counts", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-1",
      profiles: [
        { column_index: 0, profiles: [{ profile_type: "null_count" }] },
        { column_index: 1, profiles: [{ profile_type: "null_count" }] },
      ],
    }) as Record<string, unknown>;

    expect(event.method).to.equal("return_column_profiles");
    const p = event.params as Record<string, unknown>;
    expect(p.callback_id).to.equal("cb-1");
    const profiles = p.profiles as Array<Record<string, unknown>>;
    expect(profiles[0].null_count).to.equal(0);
    expect(profiles[1].null_count).to.equal(3);
  });

  it("fires return_column_profiles with summary_stats for numeric columns", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-2",
      profiles: [{ column_index: 1, profiles: [{ profile_type: "summary_stats" }] }],
    }) as Record<string, unknown>;

    const p = event.params as Record<string, unknown>;
    const profiles = p.profiles as Array<Record<string, unknown>>;
    const stats = profiles[0].summary_stats as Record<string, unknown>;
    expect(stats).to.exist;
    const nums = stats.number_stats as Record<string, unknown>;
    expect(nums.min_value).to.equal("1");
    expect(nums.max_value).to.equal("90");
  });

  it("returns string_stats for character columns", async () => {
    const getSummary = sinon.stub().resolves([]);
    const getStringStats = sinon.stub().resolves([{ numUnique: 19, numEmpty: 2 }]);
    const client = makeClient({ getColumnSummaryStats: getSummary, getColumnStringStats: getStringStats });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-3",
      profiles: [{ column_index: 0, profiles: [{ profile_type: "summary_stats" }] }],
    });
    expect(getSummary.firstCall.args[2]).to.deep.equal([]);
    expect(getStringStats.firstCall.args[2]).to.deep.equal(["NAME"]);
    const profiles = (event.params as Record<string, unknown>).profiles as Array<Record<string, unknown>>;
    expect(profiles[0].summary_stats).to.deep.equal({
      type_display: "string",
      string_stats: { num_empty: 2, num_unique: 19 },
    });
  });

  it("returns small and large histograms for a numeric column", async () => {
    const getBinningStats = sinon.stub().resolves([
      { n: 19, min: 11, max: 16, q1: 12, q3: 15, nonInteger: 0 },
    ]);
    const getCounts = sinon.stub().callsFake(async (_lib, _mem, requests) =>
      requests.map((r: { bins: { nbins: number } }) => new Array(r.bins.nbins).fill(1)),
    );
    const client = makeClient({ getColumnBinningStats: getBinningStats, getColumnHistogramCounts: getCounts });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");

    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-h",
      profiles: [{
        column_index: 1,
        profiles: [
          { profile_type: "small_histogram", params: { method: "freedman_diaconis", num_bins: 80 } },
          { profile_type: "large_histogram", params: { method: "freedman_diaconis", num_bins: 200 } },
        ],
      }],
    });

    // Binning stats are fetched once for both histograms.
    expect(getBinningStats.callCount).to.equal(1);
    expect(getBinningStats.firstCall.args[2]).to.deep.equal(["AGE"]);
    const profile = ((event.params as Record<string, unknown>).profiles as Array<Record<string, unknown>>)[0];
    const small = profile.small_histogram as { bin_edges: string[]; bin_counts: number[]; quantiles: unknown[] };
    expect(small.bin_edges[0]).to.equal("11");
    expect(small.bin_edges[small.bin_edges.length - 1]).to.equal("16");
    expect(small.bin_counts).to.have.length(small.bin_edges.length - 1);
    expect(small.quantiles).to.deep.equal([]);
    expect(profile.large_histogram).to.exist;
  });

  it("returns one bin holding every value for a constant column", async () => {
    const client = makeClient({
      getColumnBinningStats: sinon.stub().resolves([{ n: 7, min: 3, max: 3, q1: 3, q3: 3, nonInteger: 0 }]),
      getColumnHistogramCounts: sinon.stub().resolves([[0]]),
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-c",
      profiles: [{ column_index: 2, profiles: [{ profile_type: "small_histogram", params: { num_bins: 80 } }] }],
    });
    const profile = ((event.params as Record<string, unknown>).profiles as Array<Record<string, unknown>>)[0];
    expect(profile.small_histogram).to.deep.equal({ bin_edges: ["3", "3"], bin_counts: [7], quantiles: [] });
  });

  it("returns frequency tables for a character column", async () => {
    const getFreq = sinon.stub().resolves([
      { values: ["Alfred", "Alice"], counts: [1, 1], otherCount: 17 },
    ]);
    const explorer = new SasDataExplorer(makeClient({ getColumnFrequencyTables: getFreq }), "WORK", "CLASS");
    const event = await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-f",
      profiles: [{ column_index: 0, profiles: [{ profile_type: "small_frequency_table", params: { limit: 8 } }] }],
    });
    expect(getFreq.firstCall.args[2]).to.deep.equal([{ column: "NAME", limit: 8 }]);
    const profile = ((event.params as Record<string, unknown>).profiles as Array<Record<string, unknown>>)[0];
    expect(profile.small_frequency_table).to.deep.equal({
      values: ["Alfred", "Alice"], counts: [1, 1], other_count: 17,
    });
  });

  it("passes the active row filter to every profile query", async () => {
    const client = makeClient({
      getColumnBinningStats: sinon.stub().resolves([{ n: 5, min: 1, max: 9, q1: 2, q3: 7, nonInteger: 0 }]),
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await sendRpc(explorer, "set_row_filters", {
      filters: [{
        filter_type: "compare",
        column_schema: { column_index: 1 },
        params: { op: ">", value: "12" },
      }],
    });
    await sendRpcForEvent(explorer, "get_column_profiles", {
      callback_id: "cb-w",
      profiles: [{
        column_index: 1,
        profiles: [
          { profile_type: "null_count" },
          { profile_type: "small_histogram", params: { num_bins: 80 } },
        ],
      }],
    });
    for (const stub of ["getColumnNullCounts", "getColumnBinningStats", "getColumnHistogramCounts"] as const) {
      expect((client[stub] as sinon.SinonStub).lastCall.args[3], stub).to.equal("AGE > 12");
    }
  });

  it("returns {} as RPC result immediately (fire-and-forget pattern)", async () => {
    const explorer = new SasDataExplorer(makeClient(), "WORK", "CLASS");
    const rpcReply = await sendRpc(explorer, "get_column_profiles", {
      callback_id: "cb-4",
      profiles: [],
    });
    expect(rpcReply.result).to.deep.equal({});
  });
});

// ─── computeHistogramBins ─────────────────────────────────────────────────────

// ─── column profile requests the user abandons ────────────────────────────────

describe("SasDataExplorer column profiles when Positron starts over", () => {
  // Positron's summary panel sends one profile request at a time. When the
  // user scrolls or expands a column it cancels the request it is waiting for
  // and sends a new one, but a cancelled request's SAS jobs still took their
  // turn, so after a few such restarts the live request waited past Positron's
  // 10 s limit and the panel gave up with "Some summaries unavailable".
  const JOB_MS = 15;

  function replayClient() {
    const jobs: string[] = [];
    const executor = async (code: string) => {
      jobs.push(code.includes("count(*)") && !code.includes("nmiss(") ? "histogram" : "stats");
      await new Promise((r) => setTimeout(r, JOB_MS));
      return "~~SAS_START~~\nNC0=0\nHS0=19|11|16|12|15|0\nHB0=0|5\n~~SAS_END~~";
    };
    return { client: new SasClient(executor), jobs };
  }

  const request = (callbackId: string) => ({
    callback_id: callbackId,
    profiles: [
      {
        column_index: 1,
        profiles: [
          { profile_type: "null_count" },
          { profile_type: "small_histogram", params: { num_bins: 20 } },
        ],
      },
    ],
  });

  async function explorerOn(client: SasClient) {
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    // Columns known, so requests go straight to the job queue.
    Object.assign(explorer, { columns: SAMPLE_COLUMNS, unfilteredRowCount: 100 });
    const answered: unknown[] = [];
    explorer.onDidEmitEvent((e) => {
      const event = e as { method: string; params: { callback_id: string } };
      if (event.method === "return_column_profiles") {
        answered.push(event.params.callback_id);
      }
    });
    return { explorer, answered };
  }

  it("answers the newest request without running the jobs of the abandoned ones", async () => {
    const { client, jobs } = replayClient();
    const { explorer, answered } = await explorerOn(client);
    // The first request's job starts; the user then scrolls four times.
    explorer.sendMessage("msg-a", { method: "get_column_profiles", params: request("a") });
    while (jobs.length === 0) {
      await new Promise((r) => setTimeout(r, 1));
    }
    for (const id of ["b", "c", "d", "e"]) {
      explorer.sendMessage(`msg-${id}`, { method: "get_column_profiles", params: request(id) });
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, JOB_MS * 6));
    expect(answered).to.deep.equal(["e"]);
    // a's stats job was already running; then e's stats and histogram jobs.
    expect(jobs).to.deep.equal(["stats", "stats", "histogram"]);
  });

  it("still answers every request that finishes before the next one", async () => {
    const { client } = replayClient();
    const { explorer, answered } = await explorerOn(client);
    explorer.sendMessage("msg-a", { method: "get_column_profiles", params: request("a") });
    await new Promise((r) => setTimeout(r, JOB_MS * 5));
    explorer.sendMessage("msg-b", { method: "get_column_profiles", params: request("b") });
    await new Promise((r) => setTimeout(r, JOB_MS * 5));
    expect(answered).to.deep.equal(["a", "b"]);
  });

  it("drops its queued profile jobs when it is disposed", async () => {
    const { client, jobs } = replayClient();
    const { explorer, answered } = await explorerOn(client);
    explorer.sendMessage("msg-a", { method: "get_column_profiles", params: request("a") });
    while (jobs.length === 0) {
      await new Promise((r) => setTimeout(r, 1));
    }
    explorer.dispose();
    await new Promise((r) => setTimeout(r, JOB_MS * 5));
    // The stats job had started; the histogram counts never do.
    expect(jobs).to.deep.equal(["stats"]);
    expect(answered).to.deep.equal([]);
  });
});

// ─── column profiles of a large table ─────────────────────────────────────────

describe("SasDataExplorer column profiles of a large table", () => {
  const sampling = { threshold: 1_000_000, rows: 100_000 };

  function largeClient(overrides: Partial<SasClient> = {}, memtype = "DATA", rowCount = 5_000_000) {
    return makeClient({
      openDataset: sinon.stub().resolves({
        memtype, columns: SAMPLE_COLUMNS, rowCount, stamp: "s", rows: [], rowColumns: 0,
      }),
      getDatasetRowCount: sinon.stub().resolves(rowCount),
      createProfileSample: sinon.stub().resolves({ rows: 100_000, method: "point" }),
      ...overrides,
    });
  }

  const profileRequest = (id: string) => ({
    callback_id: id,
    profiles: [{ column_index: 1, profiles: [{ profile_type: "null_count" }] }],
  });

  const statsSource = (client: SasClient) =>
    (client.getColumnProfileStats as sinon.SinonStub).lastCall.args.slice(0, 2);

  it("builds a sample when it opens, and profiles the sample", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));

    const create = client.createProfileSample as sinon.SinonStub;
    expect(create).to.have.property("callCount", 1);
    const [lib, mem, table, options] = create.firstCall.args;
    expect([lib, mem]).to.deep.equal(["SASHELP", "BIG"]);
    expect(table).to.match(/^_SASDVP\d+$/);
    expect(options).to.deep.equal({ rows: 100_000, total: 5_000_000, point: true });
    expect(statsSource(client)).to.deep.equal(["WORK", table]);
  });

  it("builds the sample once for every profile request, and says so once", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    const announced: unknown[] = [];
    explorer.onDidSample((info) => announced.push(info));
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("b"));
    expect(client.createProfileSample).to.have.property("callCount", 1);
    expect(announced).to.deep.equal([
      { sampleRows: 100_000, totalRows: 5_000_000, method: "point" },
    ]);
  });

  it("doesn't use POINT= on a view", async () => {
    const client = largeClient({}, "VIEW");
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    const options = (client.createProfileSample as sinon.SinonStub).firstCall.args[3];
    expect(options.point).to.equal(false);
  });

  it("profiles the table itself when it isn't larger than the threshold", async () => {
    const client = largeClient({}, "DATA", 900_000);
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    expect(client.createProfileSample).to.have.property("callCount", 0);
    expect(statsSource(client)).to.deep.equal(["SASHELP", "BIG"]);
  });

  it("profiles the table itself when sampling is off", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(
      client, "SASHELP", "BIG", "SASHELP.BIG", { threshold: 0, rows: 100_000 },
    );
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    expect(client.createProfileSample).to.have.property("callCount", 0);
    expect(statsSource(client)).to.deep.equal(["SASHELP", "BIG"]);
  });

  it("profiles the table itself when the sample can't be built", async () => {
    const client = largeClient({ createProfileSample: sinon.stub().rejects(new Error("boom")) });
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    const announced: unknown[] = [];
    explorer.onDidSample((info) => announced.push(info));
    await explorer.warmUp();
    const event = await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    expect(statsSource(client)).to.deep.equal(["SASHELP", "BIG"]);
    expect((event.params as { callback_id: string }).callback_id).to.equal("a");
    expect(announced).to.deep.equal([]);
  });

  it("profiles every row, and asks Positron to ask again, after useAllRows", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    const events: unknown[] = [];
    explorer.onDidEmitEvent((e) => events.push(e));
    explorer.useAllRows();
    expect(events).to.deep.equal([{ method: "data_update", params: {} }]);
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("b"));
    expect(statsSource(client)).to.deep.equal(["SASHELP", "BIG"]);
    expect(client.createProfileSample).to.have.property("callCount", 1);
  });

  it("deletes its sample table on dispose", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    const table = (client.createProfileSample as sinon.SinonStub).firstCall.args[2];
    explorer.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect((client.deleteWorkTables as sinon.SinonStub).firstCall.args[0]).to.deep.equal([table]);
  });

  it("deletes a sample that finishes after dispose", async () => {
    let finish: (value: { rows: number; method: "point" }) => void = () => {};
    const client = largeClient({
      createProfileSample: sinon.stub().returns(new Promise((r) => (finish = r))),
    });
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    explorer.dispose();
    finish({ rows: 100_000, method: "point" });
    await new Promise((r) => setTimeout(r, 0));
    const table = (client.createProfileSample as sinon.SinonStub).firstCall.args[2];
    expect((client.deleteWorkTables as sinon.SinonStub).firstCall.args[0]).to.deep.equal([table]);
  });

  it("builds a new sample after the dataset changed", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    await explorer.refresh();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("b"));
    expect(client.createProfileSample).to.have.property("callCount", 2);
  });

  it("starts on the sample only after the first rows have arrived", async () => {
    let opened: (value: unknown) => void = () => {};
    const client = largeClient({
      openDataset: sinon.stub().returns(new Promise((r) => (opened = r))),
    });
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    const warm = explorer.warmUp();
    await new Promise((r) => setTimeout(r, 5));
    // The grid's own job is the only one SAS has been given.
    expect(client.createProfileSample).to.have.property("callCount", 0);
    opened({
      memtype: "DATA", columns: SAMPLE_COLUMNS, rowCount: 5_000_000, stamp: "s", rows: [], rowColumns: 0,
    });
    await warm;
    expect(client.createProfileSample).to.have.property("callCount", 1);
  });

  it("keeps the sample when Positron abandons the request that waits for it", async () => {
    let built: (value: { rows: number; method: "point" }) => void = () => {};
    const client = largeClient({
      createProfileSample: sinon.stub().returns(new Promise((r) => (built = r))),
    });
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    const answered: string[] = [];
    explorer.onDidEmitEvent((e) => {
      const event = e as { method: string; params: { callback_id: string } };
      if (event.method === "return_column_profiles") {
        answered.push(event.params.callback_id);
      }
    });
    // Positron restarts twice while the sample is still being built.
    for (const id of ["a", "b", "c"]) {
      explorer.sendMessage(`msg-${id}`, { method: "get_column_profiles", params: profileRequest(id) });
      await new Promise((r) => setTimeout(r, 2));
    }
    built({ rows: 100_000, method: "point" });
    await new Promise((r) => setTimeout(r, 10));
    const create = client.createProfileSample as sinon.SinonStub;
    expect(create).to.have.property("callCount", 1);
    // Abandoning requests never aborts the build the next one needs.
    expect(create.firstCall.args[4].aborted).to.equal(false);
    expect(answered).to.deep.equal(["c"]);
    expect(statsSource(client)).to.deep.equal(["WORK", create.firstCall.args[2]]);
  });

  it("applies the row filter to the sample", async () => {
    const client = largeClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    await explorer.warmUp();
    await sendRpc(explorer, "set_row_filters", {
      filters: [{
        filter_type: "compare",
        column_schema: { column_index: 1 },
        params: { op: ">", value: "12" },
      }],
    });
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    const table = (client.createProfileSample as sinon.SinonStub).firstCall.args[2];
    const args = (client.getColumnProfileStats as sinon.SinonStub).lastCall.args;
    expect(args.slice(0, 2)).to.deep.equal(["WORK", table]);
    expect(args[3]).to.equal("AGE > 12");
  });

  it("profiles the table itself, and says nothing, when the sample has no rows", async () => {
    const client = largeClient({
      createProfileSample: sinon.stub().resolves({ rows: 0, method: "random" }),
    });
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", sampling);
    const announced: unknown[] = [];
    explorer.onDidSample((info) => announced.push(info));
    await explorer.warmUp();
    await sendRpcForEvent(explorer, "get_column_profiles", profileRequest("a"));
    expect(statsSource(client)).to.deep.equal(["SASHELP", "BIG"]);
    expect(announced).to.deep.equal([]);
  });
});

// A replay with the real job queue: SAS runs one job at a time, so the sample
// build, which takes seconds on a big table, must not be repeated or thrown
// away when Positron restarts its profile request meanwhile.
describe("SasDataExplorer sampling with the SAS job queue", () => {
  const BUILD_MS = 40;
  const JOB_MS = 10;

  function queueClient() {
    const jobs: string[] = [];
    const executor = async (code: string) => {
      if (code.includes("%_sas_ps")) {
        jobs.push("sample");
        await new Promise((r) => setTimeout(r, BUILD_MS));
        return "~~SAS_START~~\nPS=point|100000\n~~SAS_END~~";
      }
      jobs.push(/work\._sasdvp\d+/i.test(code) ? "stats on sample" : "stats on table");
      await new Promise((r) => setTimeout(r, JOB_MS));
      return "~~SAS_START~~\nNC0=0\n~~SAS_END~~";
    };
    return { client: new SasClient(executor), jobs };
  }

  const request = (id: string) => ({
    callback_id: id,
    profiles: [{ column_index: 1, profiles: [{ profile_type: "null_count" }] }],
  });

  it("builds the sample once, and answers the newest request from it", async () => {
    const { client, jobs } = queueClient();
    const explorer = new SasDataExplorer(client, "SASHELP", "BIG", "SASHELP.BIG", {
      threshold: 1_000_000,
      rows: 100_000,
    });
    Object.assign(explorer, {
      columns: SAMPLE_COLUMNS,
      unfilteredRowCount: 5_000_000,
      memtype: "DATA",
    });
    const answered: string[] = [];
    explorer.onDidEmitEvent((e) => {
      const event = e as { method: string; params: { callback_id: string } };
      if (event.method === "return_column_profiles") {
        answered.push(event.params.callback_id);
      }
    });
    for (const id of ["a", "b", "c", "d"]) {
      explorer.sendMessage(`msg-${id}`, { method: "get_column_profiles", params: request(id) });
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, BUILD_MS + JOB_MS * 6));
    expect(answered).to.deep.equal(["d"]);
    expect(jobs).to.deep.equal(["sample", "stats on sample"]);
    explorer.dispose();
  });
});

describe("computeHistogramBins", () => {
  const stats = (o: Partial<{ n: number; min: number | null; max: number | null; q1: number | null; q3: number | null; nonInteger: number }>) => ({
    n: 100, min: 0, max: 10, q1: 2.5, q3: 7.5, nonInteger: 100, ...o,
  });

  it("uses the Freedman-Diaconis width", () => {
    // width = 2 * 5 / cbrt(1000) = 1  →  10 bins over [0, 10]
    const bins = computeHistogramBins(stats({ n: 1000 }), 80);
    expect(bins.nbins).to.equal(10);
    expect(bins.width).to.equal(1);
    expect(bins.edges).to.have.length(11);
    expect(bins.edges[0]).to.equal(0);
    expect(bins.edges[10]).to.equal(10);
  });

  it("caps the number of bins at num_bins", () => {
    const bins = computeHistogramBins(stats({ n: 1e6, max: 1000 }), 80);
    expect(bins.nbins).to.equal(80);
  });

  it("falls back to Sturges when the IQR is 0", () => {
    const bins = computeHistogramBins(stats({ n: 64, q1: 5, q3: 5 }), 80);
    expect(bins.nbins).to.equal(7); // ceil(log2(64)) + 1
  });

  it("uses one [v, v] bin for a constant column", () => {
    expect(computeHistogramBins(stats({ min: 4, max: 4 }), 80)).to.deep.equal({
      lo: 4, width: 0, nbins: 1, edges: [4, 4],
    });
  });

  it("uses no more bins than distinct integers for integer columns", () => {
    // FD would ask for 1000 * 5 / ... bins; integers 0..4 need at most 5.
    const bins = computeHistogramBins(stats({ n: 1e6, max: 4, q1: 1, q3: 3, nonInteger: 0 }), 80);
    expect(bins.nbins).to.equal(5);
  });

  it("returns an empty histogram when there are no values", () => {
    expect(computeHistogramBins(stats({ n: 0, min: null, max: null }), 80).nbins).to.equal(0);
  });
});

// ─── labels and refresh ───────────────────────────────────────────────────────

describe("SasDataExplorer labels and refresh", () => {
  it("sends column labels", async () => {
    const explorer = new SasDataExplorer(
      makeClient({
        getDatasetColumns: sinon.stub().resolves([
          { name: "AGE", type: "num", length: 8, label: "Age in years" },
          { name: "NAME", type: "char", length: 8 },
        ]),
      }),
      "WORK",
      "CLASS",
    );
    const { result } = (await sendRpc(explorer, "get_schema")) as {
      result: { columns: Array<{ column_label?: string }> };
    };
    expect(result.columns.map((c) => c.column_label)).to.deep.equal([
      "Age in years",
      undefined,
    ]);
  });

  it("sends data_update when only the rows changed", async () => {
    const client = makeClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();
    const events: unknown[] = [];
    explorer.onDidEmitEvent((e) => events.push(e));
    await explorer.refresh();
    expect(events).to.deep.equal([{ method: "data_update", params: {} }]);
    // The row count is read again.
    await sendRpc(explorer, "get_state");
    expect(client.getDatasetRowCount).to.have.property("callCount", 1);
  });

  it("sends schema_update and drops sorts when the columns changed", async () => {
    const getDatasetColumns = sinon.stub().resolves(SAMPLE_COLUMNS);
    const explorer = new SasDataExplorer(
      makeClient({ getDatasetColumns }),
      "WORK",
      "CLASS",
    );
    await explorer.warmUp();
    await sendRpc(explorer, "set_sort_columns", {
      sort_keys: [{ column_index: 2, ascending: true }],
    });
    getDatasetColumns.resolves(SAMPLE_COLUMNS.slice(0, 2));
    const events: unknown[] = [];
    explorer.onDidEmitEvent((e) => events.push(e));
    await explorer.refresh();
    expect(events).to.deep.equal([{ method: "schema_update", params: {} }]);
    const { result } = (await sendRpc(explorer, "get_state")) as {
      result: { sort_keys: unknown[]; table_shape: { num_columns: number } };
    };
    expect(result.sort_keys).to.deep.equal([]);
    expect(result.table_shape.num_columns).to.equal(2);
  });

  it("does nothing when the dataset is gone", async () => {
    const getDatasetColumns = sinon.stub().resolves(SAMPLE_COLUMNS);
    const explorer = new SasDataExplorer(
      makeClient({ getDatasetColumns }),
      "WORK",
      "CLASS",
    );
    await explorer.warmUp();
    getDatasetColumns.resolves([]);
    const events: unknown[] = [];
    explorer.onDidEmitEvent((e) => events.push(e));
    await explorer.refresh();
    expect(events).to.deep.equal([]);
  });
});

// ─── opening and the row cache ────────────────────────────────────────────────

describe("SasDataExplorer opening and row cache", () => {
  function openedClient(rowCount = 1000, overrides: Partial<SasClient> = {}) {
    const getRows = sinon.stub().callsFake(
      async (_lib, _mem, cols: string[], start: number, n: number) =>
        sampleRows(start, Math.max(0, Math.min(n, rowCount - start))).map((row) =>
          // Only the requested columns, in order.
          "|" + cols.map((c) => row.split("|")[1 + SAMPLE_COLUMNS.findIndex((s) => s.name === c)]).join("|"),
        ),
    );
    return makeClient({
      openDataset: sinon.stub().callsFake(async (_lib, _mem, { rows }: { rows: number }) => ({
        memtype: "DATA",
        columns: SAMPLE_COLUMNS,
        rowCount,
        stamp: "2000000000|1000|3",
        rows: sampleRows(0, Math.min(rows, rowCount)),
        rowColumns: 3,
      })),
      getDatasetRows: getRows,
      ...overrides,
    });
  }

  const page = (first: number, last: number, columns = [0, 1, 2]) => ({
    columns: columns.map((column_index) => ({
      column_index,
      spec: { first_index: first, last_index: last },
    })),
  });

  it("is loaded once the first rows have been sent, not before", async () => {
    const explorer = new SasDataExplorer(openedClient(), "WORK", "CLASS");
    let loaded: boolean | undefined;
    explorer.loaded.then((value) => (loaded = value));
    await explorer.warmUp();
    await sendRpc(explorer, "get_state");
    await sendRpc(explorer, "get_schema", {});
    await new Promise((r) => setTimeout(r, 0));
    expect(loaded).to.equal(undefined);
    await sendRpc(explorer, "get_data_values", page(0, 2));
    expect(await explorer.loaded).to.equal(true);
  });

  it("isn't loaded when it is disposed before it shows data", async () => {
    const explorer = new SasDataExplorer(openedClient(), "WORK", "CLASS");
    await explorer.warmUp();
    explorer.dispose();
    expect(await explorer.loaded).to.equal(false);
  });

  it("isn't loaded when reading the first rows fails", async () => {
    const explorer = new SasDataExplorer(
      openedClient(1000, { getDatasetRows: sinon.stub().rejects(new Error("boom")) }),
      "WORK",
      "CLASS",
    );
    await explorer.warmUp();
    let loaded: boolean | undefined;
    explorer.loaded.then((value) => (loaded = value));
    // Past the first block warm-up read, so this needs a read that fails.
    await sendRpc(explorer, "get_data_values", page(500, 502));
    await new Promise((r) => setTimeout(r, 0));
    expect(loaded).to.equal(undefined);
  });

  it("reads columns, row count, stamp and first rows in one job", async () => {
    const client = openedClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();

    expect(client.openDataset).to.have.property("callCount", 1);
    expect((client.openDataset as sinon.SinonStub).firstCall.args).to.deep.equal([
      "WORK", "CLASS", { rows: 50, maxColumns: 50 },
    ]);
    expect(explorer.stamp).to.equal("2000000000|1000|3");

    const { result: state } = (await sendRpc(explorer, "get_state")) as {
      result: { table_shape: { num_rows: number } };
    };
    expect(state.table_shape.num_rows).to.equal(1000);
    const { result } = (await sendRpc(explorer, "get_data_values", page(0, 2))) as {
      result: { columns: unknown[][]; row_labels: string[][] };
    };
    expect(result.columns).to.deep.equal([["N0", "N1", "N2"], ["0", "1", "2"], ["1.5", "1.5", "1.5"]]);
    expect(result.row_labels).to.deep.equal([["0"], ["1"], ["2"]]);
    // Everything came from the opening job.
    for (const stub of ["getDatasetColumns", "getDatasetRowCount", "getDatasetRows"] as const) {
      expect(client[stub], stub).to.have.property("callCount", 0);
    }
  });

  it("fetches only the missing block, once", async () => {
    const client = openedClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();

    const { result } = (await sendRpc(explorer, "get_data_values", page(195, 204))) as {
      result: { columns: unknown[][] };
    };
    expect(result.columns[1]).to.deep.equal(
      Array.from({ length: 10 }, (_, i) => String(195 + i)),
    );
    await sendRpc(explorer, "get_data_values", page(160, 240));

    // Blocks of 50 rows: 150-199 and 200-249, read once.
    const getRows = client.getDatasetRows as sinon.SinonStub;
    expect(getRows.callCount).to.equal(1);
    expect(getRows.firstCall.args.slice(0, 5)).to.deep.equal([
      "WORK", "CLASS", ["NAME", "AGE", "HEIGHT"], 150, 100,
    ]);
  });

  it("reads concurrent requests for the same rows once", async () => {
    const client = openedClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await Promise.all([
      sendRpc(explorer, "get_data_values", page(400, 450)),
      sendRpc(explorer, "get_data_values", page(400, 450)),
    ]);
    expect(client.getDatasetRows).to.have.property("callCount", 1);
  });

  it("stops at the end of the table", async () => {
    const client = openedClient(5);
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();
    const { result } = (await sendRpc(explorer, "get_data_values", page(0, 99, [1]))) as {
      result: { columns: unknown[][]; row_labels: string[][] };
    };
    expect(result.columns[0]).to.deep.equal(["0", "1", "2", "3", "4"]);
    expect(result.row_labels).to.have.length(5);
    expect(client.getDatasetRows).to.have.property("callCount", 0);
  });

  it("re-reads rows after a refresh", async () => {
    const client = openedClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();
    await explorer.refresh();
    await sendRpc(explorer, "get_data_values", page(0, 2));
    expect(client.getDatasetRows).to.have.property("callCount", 1);
  });

  it("doesn't cache a short first block of a longer table", async () => {
    // Fewer rows than expected came back: don't mistake that for the end.
    const client = openedClient(1000, {
      openDataset: sinon.stub().resolves({
        memtype: "DATA", columns: SAMPLE_COLUMNS, rowCount: 1000, stamp: "s",
        rows: sampleRows(0, 10), rowColumns: 3,
      }),
    });
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();
    await sendRpc(explorer, "get_data_values", page(0, 2));
    expect(client.getDatasetRows).to.have.property("callCount", 1);
  });

  it("deletes its view table on dispose", async () => {
    const client = openedClient();
    const explorer = new SasDataExplorer(client, "WORK", "CLASS");
    await explorer.warmUp();
    await sendRpc(explorer, "set_sort_columns", { sort_keys: [{ column_index: 1, ascending: false }] });
    await sendRpc(explorer, "get_data_values", page(0, 2));
    const table = (client.materializeDataset as sinon.SinonStub).firstCall.args[2];
    explorer.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect((client.deleteWorkTables as sinon.SinonStub).firstCall.args[0]).to.deep.equal([table]);
  });
});
