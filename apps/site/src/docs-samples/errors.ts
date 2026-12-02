// Unprinted today: the report export and the sealed value, for the page that explains reports.
import { Frond } from "@frondruntime/core";

// #region exportReport
function exportReport(report: Frond.Report) {
  const options: Frond.ExportOptions = { scrub: (text) => text.replaceAll("general", "[room]") };
  return {
    error: Frond.Report.toError(report, options),
    tags: Frond.Report.tags(report, options),
  };
}
// #endregion

// #region sensitiveValue
async function withOneUseToken(rawToken: string, send: (token: string) => Promise<void>) {
  const token = Frond.Sensitive.seal(rawToken);
  try {
    await send(Frond.Sensitive.unseal(token));
  } finally {
    Frond.Sensitive.wipe(token);
  }
}

// #endregion

export { exportReport, withOneUseToken };
