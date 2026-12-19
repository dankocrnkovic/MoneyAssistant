import { addMonths, formatMoney, todayIso, type IsoDate } from "@money/core";
import { portfolioHistory, portfolioStart, type Db } from "@money/db";
import { useAsync } from "../useAsync.ts";
import { BalanceChart } from "./BalanceChart.tsx";
import { t } from "../i18n/index.ts";

const euro = (v: number) => formatMoney(v, "EUR");
const axisFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 0 });
const axis = (v: number) => axisFmt.format(v / 100);

/**
 * Portfolio value per day against the amount invested, from the first entry (or the last
 * `months` months). Days between stored prices keep the last price, so old history is coarse.
 */
export function PortfolioValueChart({ db, version, months, height = 220 }: { db: Db; version: number; months?: number; height?: number }) {
  const today = todayIso();
  const { data } = useAsync(async () => {
    const start = await portfolioStart(db);
    if (!start) return null;
    const limit: IsoDate | null = months ? addMonths(today, -months) : null;
    const from = limit && limit > start ? limit : start;
    return portfolioHistory(db, from, today);
  }, [db, version, today, months]);
  if (data === null) return <div className="chart-empty" style={{ height }}>{t("Portfelj je prazan.")}</div>;
  if (!data) return <div style={{ height }} />;
  return (
    <BalanceChart
      start={data.from}
      values={data.values}
      split={0}
      threshold={null}
      reference={data.invested}
      seriesLabel={t("Vrijednost")}
      referenceLabel={t("uloženo")}
      valueLabel={t("vrijednost")}
      showMin={false}
      format={euro}
      formatAxis={axis}
      height={height}
      ariaLabel={t("Vrijednost portfelja i uloženi iznos kroz vrijeme")}
    />
  );
}
