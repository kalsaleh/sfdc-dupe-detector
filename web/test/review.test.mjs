import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BUILD } from "../js/build.js";
import { parseCsv } from "../js/csv.js";
import { computeScore } from "../js/fuzzy.js";
import { accountExportGate, suggestMapping } from "../js/headers.js";
import { findDuplicateGroups } from "../js/match.js";
import { sfKey } from "../js/normalize.js";
import { buildRecords } from "../js/records.js";

const EMEA_HEADERS = [
  "Salesforce account ID",
  "Account name",
  "Website",
  "Domain",
  "Domain (text field)",
  "Domain aliases (Harmonic)",
  "LinkedIn company URL",
  "LinkedIn company ID (parsed from URL)",
  "Parent account Salesforce ID",
  "Parent account name",
  "Ultimate parent Salesforce ID",
  "Ultimate parent name",
  "ZoomInfo company ID",
  "Billing city",
  "Billing state",
  "Billing postal code",
  "Billing country",
  "Billing country code",
  "Shipping country",
  "Country (FY27)",
  "Country (Clearbit)",
  "Geo",
  "Region",
  "Owner Salesforce user ID",
  "Owner name",
  "Account type",
  "Account sub-type",
  "Industry",
  "Account stage",
  "Duplicate status",
  "ARR",
  "Employee count",
  "Employee count (LinkedIn)",
  "Created date",
  "Last modified date",
];

test("parses quoted commas and keeps the header", () => {
  const parsed = parseCsv('"Salesforce account ID","Account name","Domain"\n"001","Acme, Inc.","acme.com"\n');
  assert.deepEqual(parsed.headers, ["Salesforce account ID", "Account name", "Domain"]);
  assert.equal(parsed.rows[0][1], "Acme, Inc.");
});

test("detects a semicolon delimiter", () => {
  const parsed = parseCsv("Account name;Website\nAcme;https://acme.com\n");
  assert.equal(parsed.delimiter, ";");
  assert.deepEqual(parsed.headers, ["Account name", "Website"]);
});

test("suggests the EMEA export columns and does not steal parent or employee fields", () => {
  const { mapping, confidence, familiarity } = suggestMapping(EMEA_HEADERS);
  assert.equal(familiarity, "familiar");
  assert.deepEqual(mapping.accountId, ["Salesforce account ID"]);
  assert.deepEqual(mapping.name, ["Account name"]);
  assert.deepEqual(mapping.website, ["Website"]);
  assert.deepEqual(new Set(mapping.domain), new Set([
    "Domain",
    "Domain (text field)",
    "Domain aliases (Harmonic)",
  ]));
  assert.deepEqual(mapping.linkedinUrl, ["LinkedIn company URL"]);
  assert.deepEqual(mapping.linkedinId, ["LinkedIn company ID (parsed from URL)"]);
  assert.deepEqual(mapping.zoominfoId, ["ZoomInfo company ID"]);
  assert.deepEqual(mapping.parentId, ["Parent account Salesforce ID"]);
  assert.deepEqual(mapping.parentName, ["Parent account name"]);
  assert.deepEqual(mapping.ultimateParentId, ["Ultimate parent Salesforce ID"]);
  assert.deepEqual(mapping.country, ["Billing country"]);
  assert.deepEqual(mapping.stage, ["Account stage"]);
  assert.deepEqual(mapping.arr, ["ARR"]);
  assert.deepEqual(mapping.employees, ["Employee count"]);
  assert.deepEqual(mapping.employeesLinkedIn, ["Employee count (LinkedIn)"]);
  assert.ok(mapping.show.includes("Owner name"));
  assert.ok(!mapping.show.includes("Billing country"));
  assert.equal(confidence.name, "high");
  assert.equal(mapping.accountId.includes("Parent account Salesforce ID"), false);
  assert.equal(mapping.linkedinId.includes("Employee count (LinkedIn)"), false);
  assert.deepEqual(mapping.ownerName, ["Owner name"]);
  assert.deepEqual(mapping.created, ["Created date"]);
  for (const role of ["website", "domain", "linkedinUrl", "linkedinId", "zoominfoId"]) {
    assert.equal(mapping[role].some((column) => /parent/i.test(column)), false);
  }
  assert.equal(mapping.website.includes("ZoomInfo company ID"), false);
  assert.equal(mapping.website.includes("Domain aliases (Harmonic)"), false);
  assert.equal(mapping.linkedinId.includes("ZoomInfo company ID"), false);
});

test("asks for a mapping when the headers are unknown", () => {
  const { mapping, familiarity } = suggestMapping(["Foo", "Bar", "Notes"]);
  assert.equal(familiarity, "unknown");
  assert.deepEqual(mapping.name, []);
  assert.deepEqual(mapping.website, []);
  assert.deepEqual(mapping.domain, []);
  assert.deepEqual(mapping.accountId, []);
});

test("recognizes renamed columns without assuming the EMEA header text", () => {
  const { mapping, familiarity } = suggestMapping(["Company", "ZI ID", "Email domain", "LinkedIn"]);
  assert.equal(familiarity, "partial");
  assert.deepEqual(mapping.name, ["Company"]);
  assert.deepEqual(mapping.zoominfoId, ["ZI ID"]);
  assert.deepEqual(mapping.domain, ["Email domain"]);
  assert.deepEqual(mapping.linkedinUrl, []);
  assert.deepEqual(mapping.linkedinId, []);
});

test("groups exact keys, keeps country out of matching, and suggests the parent", () => {
  const headers = [
    "Salesforce account ID",
    "Account name",
    "Website",
    "Domain",
    "Domain aliases (Harmonic)",
    "LinkedIn company URL",
    "LinkedIn company ID (parsed from URL)",
    "ZoomInfo company ID",
    "Parent account Salesforce ID",
    "Billing country",
    "Account stage",
    "ARR",
  ];
  const rows = [
    ["001000000000002", "Acme UK", "https://www.acme.com/uk", "", "acme.com", "", "", "Z-1", "001000000000001AAA", "United Kingdom", "Prospect", "1000"],
    ["001000000000001", "Acme", "https://acme.com", "acme.com", "", "https://www.linkedin.com/company/acme", "", "Z-1", "", "United Kingdom", "Customer", "50000"],
    ["001000000000010", "Umbrella", "", "", "", "https://www.linkedin.com/company/12345", "", "", "", "Spain", "Customer", "5"],
    ["001000000000011", "Umbrella Holdings", "", "", "", "", "12345", "", "", "Spain", "Prospect", "1"],
    ["001000000000020", "Globex", "https://globex.com", "globex.com", "", "", "", "", "", "France", "Customer", "10"],
    ["001000000000021", "Initech", "https://initech.com", "initech.com", "", "", "", "", "", "France", "Customer", "10"],
    ["001000000000030", "Alpha Social", "https://linkedin.com/company/alpha", "linkedin.com", "", "", "", "", "", "Germany", "Customer", "10"],
    ["001000000000031", "Beta Social", "https://www.linkedin.com", "linkedin.com", "", "", "", "", "", "Germany", "Customer", "12"],
    ["001000000000040", "One Off", "", "", "", "", "", "n/a", "", "Italy", "New", "1"],
    ["001000000000041", "Two Off", "", "", "", "", "", "N/A", "", "Italy", "New", "1"],
    ["001000000000050", "Northwind Traders", "", "", "", "", "", "", "", "Germany", "Prospect", "10"],
    ["001000000000051", "Northwind Trader", "", "", "", "", "", "", "", "Germany", "New", "1"],
    ["001000000000060", "Acme", "", "", "", "", "", "", "", "Ireland", "Prospect", "3"],
    ["001000000000061", "Acme International Logistics", "", "", "", "", "", "", "", "Ireland", "Customer", "90"],
    ["001000000000070", "Parent Co", "", "parentco.com", "", "", "", "", "", "United States", "Prospect", "10"],
    ["001000000000071", "Child Co", "", "parentco.com", "", "", "", "", "001000000000070", "United States", "Customer", "999999"],
    ["001000000000080", "Same Name", "", "", "", "", "", "ZI-9", "", "United States", "Customer", "10"],
    ["001000000000081", "Same Name", "", "", "", "", "", "ZI-9", "", "United States", "Prospect", "999999"],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id).sort();

  const acme = groups.find((group) => ids(group).includes("001000000000001") && ids(group).includes("001000000000002"));
  assert.ok(acme);
  assert.deepEqual(ids(acme), ["001000000000001", "001000000000002"]);
  assert.equal(acme.survivorKey, "001000000000001");
  assert.ok(acme.matchTypes.includes("website"));
  assert.ok(acme.matchTypes.includes("zoominfo"));
  assert.equal(acme.matchTypes.includes("alias"), false);
  assert.equal(sfKey("001000000000001AAA"), sfKey("001000000000001"));

  const umbrella = groups.find((group) => ids(group).includes("001000000000010"));
  assert.ok(umbrella);
  assert.deepEqual(ids(umbrella), ["001000000000010", "001000000000011"]);
  assert.ok(umbrella.matchTypes.includes("linkedin_url"));
  assert.ok(umbrella.matchTypes.includes("linkedin_id"));

  assert.equal(groups.some((group) => ids(group).includes("001000000000020") && ids(group).includes("001000000000021")), false);
  assert.equal(groups.some((group) => ids(group).includes("001000000000030")), false);
  assert.equal(groups.some((group) => ids(group).includes("001000000000040")), false);
  assert.equal(groups.some((group) => ids(group).includes("001000000000060") && ids(group).includes("001000000000061")), false);
  const sameAcme = groups.find((group) => ids(group).includes("001000000000060"));
  assert.ok(sameAcme);
  assert.notEqual(sameAcme.tier, 1);
  assert.ok(ids(sameAcme).includes("001000000000001"));

  const northwind = groups.find((group) => ids(group).includes("001000000000050"));
  assert.ok(northwind);
  assert.deepEqual(northwind.matchTypes, ["name"]);
  assert.notEqual(northwind.tier, 1);
  assert.equal(northwind.signals[0].type, "name");
  assert.equal(northwind.survivorKey, "001000000000050");
  assert.equal(acme.tier, 2);
  assert.match(acme.reason, /acme\.com/);
  assert.match(acme.reason, /names do not match/);
  assert.ok(acme.signals.some((signal) => signal.value === "acme.com" && signal.types.includes("website")));
  assert.equal(umbrella.tier, 2);
  assert.match(umbrella.reason, /12345/);
  assert.match(umbrella.reason, /names do not match/);
  assert.ok(umbrella.signals.some((signal) => signal.types.includes("linkedin_id") && signal.value === "12345"));

  const parent = groups.find((group) => ids(group).includes("001000000000070"));
  assert.equal(parent.tier, 2);
  assert.match(parent.reason, /parentco\.com/);
  assert.match(parent.reason, /names do not match/);
  assert.equal(parent.survivorKey, "001000000000070");
  assert.match(parent.survivorReasons.join(" "), /parent/i);

  const stage = groups.find((group) => ids(group).includes("001000000000080"));
  assert.notEqual(stage.tier, 1);
  assert.match(stage.reason, /ZI-9/);
  assert.equal(stage.survivorKey, "001000000000080");
  assert.ok(computeScore("northwind traders", "northwind trader") >= 85);
  assert.equal(computeScore("acme", "acme international logistics"), 0);
  assert.equal(computeScore("orange", "orange business services"), 0);
  assert.equal(computeScore("siemens", "siemens energy"), 0);
  assert.equal(computeScore("philips", "philips lighting"), 0);
  assert.equal(computeScore("orange belgium", "orange france"), 0);
});

test("brand tokens do not create a tier 1 group, and exact identifiers still do", () => {
  const headers = [
    "Salesforce account ID",
    "Account name",
    "Website",
    "Domain",
    "LinkedIn company URL",
    "LinkedIn company ID (parsed from URL)",
    "ZoomInfo company ID",
  ];
  const blank = ["", "", "", "", ""];
  const rows = [
    ["O-1", "Orange", ...blank],
    ["O-2", "Orange", ...blank],
    ["O-3", "Orange Business Services", ...blank],
    ["O-4", "Orange Cyberdefense", ...blank],
    ["O-5", "Orange Belgium", ...blank],
    ["O-6", "Orange France", ...blank],
    ["S-1", "Siemens", ...blank],
    ["S-2", "Siemens Energy", ...blank],
    ["S-3", "Siemens Healthineers", ...blank],
    ["P-1", "Philips", ...blank],
    ["P-2", "Philips Lighting", ...blank],
    ["P-3", "Philips Healthcare", ...blank],
    ["P-4", "Koninklijke Philips", ...blank],
    ["P-5", "Philips", "https://www.philips.com", "philips.com", "", "", "ZI-PH"],
    ["P-6", "Philips Healthcare", "https://philips.com/about", "", "", "", "ZI-PH"],
    ["L-1", "Slug One", "", "", "https://www.linkedin.com/company/orange", "", ""],
    ["L-2", "Slug Two", "", "", "https://www.linkedin.com/company/orange", "", ""],
    ["Z-1", "Totally Unrelated", "", "", "", "", "ZI-ORANGE"],
    ["Z-2", "Also Unrelated", "", "", "", "", "ZI-ORANGE"],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const withIds = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);

  const containsBoth = (a, b) => groups.some((group) => {
    const members = withIds(group);
    return members.includes(a) && members.includes(b);
  });

  assert.equal(containsBoth("O-1", "O-3"), false);
  assert.equal(containsBoth("O-1", "O-4"), false);
  assert.equal(containsBoth("O-5", "O-6"), false);
  assert.equal(containsBoth("S-1", "S-2"), false);
  assert.equal(containsBoth("S-2", "S-3"), false);
  assert.equal(containsBoth("P-1", "P-2"), false);
  assert.equal(containsBoth("P-2", "P-3"), false);
  assert.equal(containsBoth("P-1", "P-4"), false);

  const orange = groups.find((group) => withIds(group).includes("O-1"));
  assert.ok(orange);
  assert.deepEqual(withIds(orange).sort(), ["O-1", "O-2"]);
  assert.notEqual(orange.tier, 1);
  assert.equal(orange.signals[0].label, "Same normalized account name");
  assert.equal(orange.signals[0].value, "orange");

  for (const group of groups) {
    const members = withIds(group);
    const brandOnly = members.every((id) => /^(O|S|P|L)-/.test(id));
    if (brandOnly && !members.includes("P-5") && !members.includes("P-6")) assert.notEqual(group.tier, 1);
  }

  const philips = groups.find((group) => withIds(group).includes("P-5") && withIds(group).includes("P-6"));
  assert.ok(philips);
  assert.equal(philips.tier, 2);
  assert.ok(withIds(philips).includes("P-6"));
  assert.match(philips.reason, /philips\.com/);
  assert.match(philips.reason, /names do not match/);
  assert.ok(philips.signals.some((signal) => signal.value === "philips.com" && signal.types.includes("website")));
  assert.ok(philips.signals.some((signal) => signal.value === "ZI-PH" && signal.types.includes("zoominfo")));

  const slug = groups.find((group) => withIds(group).includes("L-1"));
  assert.ok(slug);
  assert.equal(slug.tier, 2);
  assert.ok(slug.signals.some((signal) => signal.value === "orange" && signal.types.includes("linkedin_url")));
  assert.equal(slug.signals.some((signal) => signal.types.includes("linkedin_id")), false);

  const zoom = groups.find((group) => withIds(group).includes("Z-1"));
  assert.notEqual(zoom.tier, 1);
  assert.ok(zoom.signals.some((signal) => signal.value === "ZI-ORANGE"));
});

test("shared ZoomInfo, domain aliases, and ultimate parent do not make a tier 1 clique", () => {
  const headers = [
    "Salesforce account ID",
    "Account name",
    "Website",
    "Domain",
    "Domain (text field)",
    "Domain aliases (Harmonic)",
    "LinkedIn company URL",
    "LinkedIn company ID (parsed from URL)",
    "ZoomInfo company ID",
    "Ultimate parent Salesforce ID",
  ];
  const rows = [
    ["O-1", "Orange", "https://www.orange.com", "orange.com", "orange.com extra.test", "orange.info, wanadoo.fr", "", "", "90572188", "UP-1"],
    ["O-2", "Orange", "https://orange.com/fr", "orange.com", "", "orange.info", "", "", "90572188", "UP-1"],
    ["IH", "Association Region Nord DES Auditeurs Institut DES Hautes Etudes Defense Nationale (Ihedn)", "", "ihedn.fr", "", "orange.info, defense.gouv.fr", "", "", "90572188", "UP-1"],
    ["NV", "NAVMAR Maritime Expertise and Consulting", "", "navmar.com", "", "orange.info", "", "", "90572188", "UP-1"],
    ["S-1", "Siemens", "https://siemens.com", "siemens.com", "", "siemens.io", "", "", "ZI-SIE", "UP-S"],
    ["S-2", "Siemens Energy", "https://siemens-energy.com", "siemens-energy.com", "", "siemens.io", "", "", "ZI-SIE", "UP-S"],
    ["S-3", "Siemens Healthineers", "https://siemens-healthineers.com", "siemens-healthineers.com", "", "siemens.io", "", "", "ZI-SIE", "UP-S"],
    ["S-4", "Atos", "https://atos.net", "atos.net", "", "atos.net", "", "", "ZI-SIE", "UP-S"],
    ["S-5", "Bertelsmann", "https://bertelsmann.com", "bertelsmann.com", "", "bertelsmann.de", "", "", "ZI-SIE", "UP-S"],
    ["S-6", "Roboyo", "https://roboyo.global", "roboyo.global", "", "roboyo.global", "", "", "ZI-SIE", "UP-S"],
    ["A-1", "Only Alias One", "", "one.example", "", "shared-alias.example", "", "", "", ""],
    ["A-2", "Only Alias Two", "", "two.example", "", "shared-alias.example", "", "", "", ""],
    ["D-1", "Primary Domain One", "", "shared-primary.example", "", "", "", "", "", ""],
    ["D-2", "Primary Domain Two", "", "shared-primary.example", "", "", "", "", "", ""],
    ["L-1", "List Owner", "", "list-owner.example, borrowed.example", "", "", "", "", "", ""],
    ["L-2", "List Borrower", "", "borrowed.example", "", "", "", "", "", ""],
    ["Z-A", "Zoom Only A", "", "", "", "", "", "", "ZI-ONLY", ""],
    ["Z-B", "Zoom Only B", "", "", "", "", "", "", "ZI-ONLY", ""],
    ["U-1", "Parent Child One", "", "", "", "", "", "", "", "UP-ONLY"],
    ["U-2", "Parent Child Two", "", "", "", "", "", "", "", "UP-ONLY"],
    ["W-1", "Wide One", "https://portal.example", "portal.example", "", "", "", "", "", ""],
    ["W-2", "Wide Two", "https://portal.example", "portal.example", "", "", "", "", "", ""],
    ["W-3", "Wide Three", "https://portal.example", "portal.example", "", "", "", "", "", ""],
    ["W-4", "Wide Four", "https://portal.example", "portal.example", "", "", "", "", "", ""],
    ["T-1", "Transitive Left", "", "", "", "", "", "", "ZI-TRANS", ""],
    ["T-2", "Transitive Middle", "", "middle.example", "", "bridge.example", "", "", "ZI-TRANS", ""],
    ["T-3", "Transitive Right", "", "right.example", "", "bridge.example", "", "", "", ""],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  const tier1 = groups.filter((group) => group.tier === 1);
  const together = (tier, a, b) => groups.some((group) => group.tier === tier && ids(group).includes(a) && ids(group).includes(b));

  const orange = tier1.find((group) => ids(group).includes("O-1"));
  assert.ok(orange);
  assert.deepEqual(ids(orange).sort(), ["O-1", "O-2"]);
  assert.equal(ids(orange).includes("IH"), false);
  assert.equal(ids(orange).includes("NV"), false);
  assert.match(orange.reason, /orange\.com/);
  assert.match(orange.reason, /same name/);
  assert.ok(orange.signals.some((signal) => signal.value === "orange.com" && signal.label === "Same primary website"));
  assert.equal(/domain alias/.test(orange.reason), false);

  const ihedn = groups.find((group) => ids(group).includes("IH") && ids(group).includes("O-1"));
  assert.ok(ihedn);
  assert.equal(ihedn.tier, 2);
  assert.match(ihedn.reason, /90572188|orange\.info/);
  assert.match(ihedn.reason, /names do not match/);
  const navmar = groups.find((group) => ids(group).includes("NV") && ids(group).includes("O-1"));
  assert.ok(navmar);
  assert.equal(navmar.tier, 2);
  assert.match(navmar.reason, /names do not match/);

  assert.equal(tier1.some((group) => ids(group).includes("IH") || ids(group).includes("NV")), false);
  assert.equal(tier1.some((group) => ["S-1", "S-2", "S-3", "S-4", "S-5", "S-6"].filter((id) => ids(group).includes(id)).length > 1), false);
  assert.equal(together(1, "S-1", "S-4"), false);
  assert.equal(together(1, "S-1", "S-5"), false);
  assert.equal(together(2, "S-1", "S-4"), true);
  assert.equal(together(2, "S-2", "S-5"), true);
  assert.match(groups.find((group) => ids(group).includes("S-1") && ids(group).includes("S-5")).reason, /ZI-SIE/);
  assert.match(groups.find((group) => ids(group).includes("S-1") && ids(group).includes("S-5")).reason, /names do not match/);
  assert.equal(together(1, "A-1", "A-2"), false);
  assert.equal(together(1, "Z-A", "Z-B"), false);
  assert.equal(together(1, "U-1", "U-2"), false);
  assert.equal(groups.some((group) => ids(group).includes("U-1") && ids(group).includes("U-2")), false);
  assert.equal(together(1, "T-1", "T-3"), false);
  assert.equal(groups.some((group) => ids(group).includes("T-1") && ids(group).includes("T-3")), false);
  assert.equal(tier1.some((group) => ids(group).includes("W-1") && ids(group).length > 3), false);
  assert.equal(tier1.some((group) => ["W-1", "W-2", "W-3", "W-4"].every((id) => ids(group).includes(id))), false);

  const primary = groups.find((group) => ids(group).includes("D-1") && ids(group).includes("D-2"));
  assert.ok(primary);
  assert.equal(primary.tier, 2);
  assert.match(primary.reason, /shared-primary\.example/);
  assert.match(primary.reason, /names do not match/);
  assert.equal(tier1.some((group) => ids(group).includes("D-1")), false);

  const borrower = groups.find((group) => ids(group).includes("L-1") && ids(group).includes("L-2"));
  if (borrower) assert.notEqual(borrower.tier, 1);

  for (const group of tier1) {
    const names = new Set(ids(group).map((id) => records.find((record) => record.id === id).nameNorm));
    assert.equal(names.size, 1);
    assert.ok(group.matchTypes.some((type) => type === "website" || type === "domain" || type === "linkedin_id"));
    assert.match(group.reason, /same name|similar name/);
  }
});

test("a shared primary domain does not make IHEDN a tier 1 duplicate of Orange", () => {
  const headers = ["Salesforce account ID", "Account name", "Website", "Domain", "ZoomInfo company ID", "Ultimate parent Salesforce ID", "Owner name", "Created date"];
  const ihedn = "Association Region Nord DES Auditeurs Institut DES Hautes Etudes Defense Nationale (Ihedn)";
  const navmar = "NAVMAR Maritime Expertise and Consulting";
  const rows = [
    ["O-1", "Orange", "https://www.orange.com", "orange.info", "90572188", "UP-1", "Ada", "2020-01-01"],
    ["O-2", "Orange", "https://orange.com/fr", "orange.info", "90572188", "UP-1", "Ben", "2021-02-02"],
    ["IH", ihedn, "https://www.ihedn.fr", "orange.info", "90572188", "UP-1", "Cara", "2019-03-03"],
    ["NV", navmar, "https://navmar.example", "orange.info", "90572188", "UP-1", "Dan", "2018-04-04"],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  const tier1 = groups.filter((group) => group.tier === 1);
  assert.equal(tier1.some((group) => ids(group).includes("IH") || ids(group).includes("NV")), false);
  const oranges = tier1.find((group) => ids(group).includes("O-1"));
  assert.ok(oranges);
  assert.deepEqual(ids(oranges).sort(), ["O-1", "O-2"]);
  assert.match(oranges.reason, /orange\.com|orange\.info/);
  assert.match(oranges.reason, /same name/);
  const pair = groups.find((group) => ids(group).includes("IH") && ids(group).includes("O-1"));
  assert.equal(pair.tier, 2);
  assert.match(pair.reason, /orange\.info/);
  assert.match(pair.reason, /names do not match/);
  assert.equal(groups.some((group) => group.tier === 1 && ids(group).includes("IH") && ids(group).includes("NV")), false);
});

test("a high name score plus a primary website is tier 1, and the name score alone is not", () => {
  const headers = ["Salesforce account ID", "Account name", "Website"];
  const rows = [
    ["N-1", "Northwind Traders", "https://northwind.example"],
    ["N-2", "Northwind Trader", "https://www.northwind.example"],
    ["N-3", "Northwind Traders", ""],
    ["N-4", "Northwind Trader", ""],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  const strong = groups.find((group) => ids(group).includes("N-1") && ids(group).includes("N-2"));
  assert.equal(strong.tier, 1);
  assert.match(strong.reason, /northwind\.example/);
  assert.match(strong.reason, /similar name/);
  const names = groups.find((group) => ids(group).includes("N-3") && ids(group).includes("N-4"));
  assert.ok(names);
  assert.notEqual(names.tier, 1);
});

const SALESFORCE_HEADERS = [
  "Id",
  "Name",
  "Website",
  "BillingCountry",
  "BillingCity",
  "BillingState",
  "Type",
  "Industry",
  "OwnerId",
  "ParentId",
  "CreatedDate",
  "LastModifiedDate",
];

test("maps a Salesforce Account export that uses API names", () => {
  const { mapping } = suggestMapping(SALESFORCE_HEADERS);
  assert.deepEqual(mapping.accountId, ["Id"]);
  assert.deepEqual(mapping.name, ["Name"]);
  assert.deepEqual(mapping.website, ["Website"]);
  assert.deepEqual(mapping.country, ["BillingCountry"]);
  assert.deepEqual(mapping.billingCity, ["BillingCity"]);
  assert.deepEqual(mapping.billingState, ["BillingState"]);
  assert.deepEqual(mapping.accountType, ["Type"]);
  assert.deepEqual(mapping.industry, ["Industry"]);
  assert.deepEqual(mapping.parentId, ["ParentId"]);
  assert.deepEqual(mapping.created, ["CreatedDate"]);
  assert.deepEqual(mapping.modified, ["LastModifiedDate"]);
  assert.equal(mapping.accountId.includes("OwnerId"), false);
  assert.equal(mapping.ownerName.includes("OwnerId"), false);
  for (const role of ["website", "domain", "linkedinUrl", "linkedinId", "zoominfoId"]) {
    assert.equal(mapping[role].includes("Id"), false);
    assert.equal(mapping[role].includes("ParentId"), false);
    assert.equal(mapping[role].includes("OwnerId"), false);
  }
});

test("Salesforce API headers keep IHEDN out of the Orange tier 1 group", () => {
  const ihedn = "Association Region Nord DES Auditeurs Institut DES Hautes Etudes Defense Nationale (Ihedn)";
  const rows = [
    ["001000000000001AAA", "Orange", "https://www.orange.com", "France", "Paris", "", "Customer", "Telecom", "005000000000001AAA", "", "2020-01-01", "2024-01-01"],
    ["001000000000002AAA", "Orange", "https://orange.com/fr", "France", "Lyon", "", "Prospect", "Telecom", "005000000000002AAA", "001000000000001AAA", "2021-02-02", "2024-02-02"],
    ["001000000000003AAA", ihedn, "https://orange.info", "France", "Lille", "", "Customer", "Education", "005000000000003AAA", "", "2019-03-03", "2024-03-03"],
    ["001000000000004AAA", "NAVMAR Maritime Expertise and Consulting", "https://navmar.example", "France", "Brest", "", "Prospect", "Maritime", "005000000000004AAA", "", "2018-04-04", "2024-04-04"],
    ["001000000000005AAA", "Siemens", "https://siemens.com", "Germany", "Munich", "", "Customer", "Industrial", "005000000000005AAA", "", "2017-01-01", "2024-05-05"],
    ["001000000000006AAA", "Atos", "https://atos.net", "France", "Paris", "", "Prospect", "Technology", "005000000000006AAA", "", "2016-01-01", "2024-06-06"],
    ["001000000000007AAA", "Bertelsmann", "https://bertelsmann.com", "Germany", "Guetersloh", "", "Customer", "Media", "005000000000007AAA", "", "2015-01-01", "2024-07-07"],
  ];
  const { mapping } = suggestMapping(SALESFORCE_HEADERS);
  const gate = accountExportGate(SALESFORCE_HEADERS, rows, mapping);
  assert.equal(gate.ok, true);
  const records = buildRecords(SALESFORCE_HEADERS, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  const tier1 = groups.filter((group) => group.tier === 1);
  assert.equal(tier1.length, 1);
  assert.deepEqual(ids(tier1[0]).sort(), ["001000000000001AAA", "001000000000002AAA"]);
  assert.match(tier1[0].reason, /orange\.com/);
  assert.match(tier1[0].reason, /same name/);
  assert.equal(tier1.some((group) => ids(group).some((id) => id.endsWith("003AAA") || id.endsWith("004AAA"))), false);
  assert.equal(groups.some((group) => ["001000000000005AAA", "001000000000006AAA", "001000000000007AAA"].filter((id) => ids(group).includes(id)).length > 1), false);
});

test("a shared website with a different name is tier 2 for a Salesforce export", () => {
  const headers = ["Id", "Name", "Website"];
  const rows = [
    ["001000000000011AAA", "Orange", "https://orange.info"],
    ["001000000000012AAA", "Orange", "https://www.orange.info"],
    ["001000000000013AAA", "Association Region Nord DES Auditeurs Institut DES Hautes Etudes Defense Nationale (Ihedn)", "https://orange.info/nord"],
  ];
  const { mapping } = suggestMapping(headers);
  const records = buildRecords(headers, rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  const tier1 = groups.filter((group) => group.tier === 1);
  assert.equal(tier1.length, 1);
  assert.equal(ids(tier1[0]).includes("001000000000013AAA"), false);
  const pair = groups.find((group) => ids(group).includes("001000000000013AAA") && ids(group).includes("001000000000011AAA"));
  assert.equal(pair.tier, 2);
  assert.match(pair.reason, /orange\.info/);
  assert.match(pair.reason, /names do not match/);
});

test("a company_id ICP extract is not accepted as a Salesforce Account export", () => {
  const headers = ["company_id", "company_name", "domain", "is_crm"];
  const rows = [
    ["c-1", "Orange", "orange.com", "false"],
    ["c-2", "Orange Business", "orange.com", "true"],
    ["c-3", "IHEDN", "ihedn.fr", "false"],
  ];
  const { mapping } = suggestMapping(headers);
  const gate = accountExportGate(headers, rows, mapping);
  assert.equal(gate.ok, false);
  assert.equal(gate.companyKey, true);
  assert.equal(gate.distinctIds, 0);
  assert.match(gate.message, /company_id/);
  assert.match(gate.message, /no Salesforce Account IDs/);
  assert.equal(mapping.accountId.includes("company_id"), false);
});

test("company_id does not reject a file that also has distinct Account IDs", () => {
  const headers = ["Id", "company_id", "Name", "Website"];
  const rows = [
    ["001000000000021AAA", "c-1", "Orange", "https://orange.com"],
    ["001000000000022AAA", "c-2", "Orange", "https://www.orange.com/fr"],
    ["", "c-3", "IHEDN", "https://orange.com/ihedn"],
    ["not-an-account", "c-4", "NAVMAR", "https://navmar.example"],
  ];
  const { mapping } = suggestMapping(headers);
  const gate = accountExportGate(headers, rows, mapping);
  assert.equal(gate.ok, true);
  assert.equal(gate.companyKey, true);
  assert.equal(gate.distinctIds, 2);
  assert.equal(gate.missing, 1);
  assert.equal(gate.invalid, 1);
  assert.equal(gate.rows.length, 2);
  assert.match(gate.notice, /blank Account ID/);
  assert.match(gate.notice, /not a Salesforce Account ID/);
  assert.equal(gate.message, "");
  const records = buildRecords(headers, gate.rows, mapping);
  const { groups } = findDuplicateGroups(records);
  const ids = (group) => group.memberKeys.map((key) => records.find((record) => record.key === key).id);
  assert.equal(groups.some((group) => ids(group).includes("001000000000021AAA") && group.tier === 1), true);
  assert.equal(groups.some((group) => ids(group).some((id) => id === "" || id === "not-an-account")), false);
});

test("a few blank Account IDs do not block the rows that have them", () => {
  const headers = ["Id", "Name", "Website"];
  const rows = [
    ["001000000000031AAA", "Orange", "https://orange.com"],
    ["001000000000032AAA", "Orange", "https://orange.com"],
  ];
  for (let i = 0; i < 8; i += 1) rows.push(["", `Blank ${i}`, "https://blank.example"]);
  const { mapping } = suggestMapping(headers);
  const gate = accountExportGate(headers, rows, mapping);
  assert.equal(gate.ok, true);
  assert.equal(gate.rows.length, 2);
  assert.equal(gate.missing, 8);
  assert.match(gate.notice, /8 rows with a blank Account ID/);
});

test("the published build id is the same in the page, the worker, and the module", () => {
  assert.equal(BUILD, "20261210a");
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../js/worker.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(page, new RegExp(`Build ${BUILD}`));
  assert.match(page, new RegExp(`app\\.js\\?v=${BUILD}`));
  assert.match(worker, new RegExp(`BUILD = "${BUILD}"`));
  assert.match(app, new RegExp(`build\\.js\\?v=${BUILD}`));
});
