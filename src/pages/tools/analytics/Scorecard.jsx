import React from "react";
import { Tile, Tiles } from "./parts";
import { fmtNum, fmtPct, fmtPosition } from "./format";

const rel = (current, previous) => (previous > 0 ? (current - previous) / previous : null);

function SearchTiles({ summary }) {
  const { gsc, bing, traffic } = summary;
  const organic = traffic?.groups?.current?.organic;
  const prevOrganic = traffic?.groups?.previous?.organic;
  return (
    <>
      <Tile label="Google clicks" value={gsc ? fmtNum(gsc.current.clicks) : null} delta={gsc?.change.clicks} />
      <Tile label="Google impressions" value={gsc ? fmtNum(gsc.current.impressions) : null} delta={gsc?.change.impressions} />
      <Tile label="Google CTR" value={gsc ? fmtPct(gsc.current.ctr) : null} delta={gsc?.change.ctr} />
      <Tile label="Google position" value={gsc ? fmtPosition(gsc.current.position) : null} delta={gsc?.change.position} invert absolute />
      <Tile label="Bing clicks" value={bing ? fmtNum(bing.current.clicks) : null} delta={bing?.change.clicks} />
      <Tile
        label="Organic visits"
        value={organic ? fmtNum(organic.sessions) : null}
        delta={organic ? rel(organic.sessions, prevOrganic?.sessions || 0) : null}
      />
    </>
  );
}

function AiTiles({ summary }) {
  const { traffic, bots, ai } = summary;
  const a = ai.answers;
  const shown = ai.checks.filter((c) => !c.error && c.has_ai_overview);
  const overviewCited = shown.filter((c) => c.cited).length;
  return (
    <>
      <Tile
        label="Named in answers"
        value={a ? fmtPct(a.named / a.tested, 0) : null}
        delta={a?.compare ? rel(a.compare.named.now, a.compare.named.before) : null}
      />
      <Tile
        label="Cited as a source"
        value={a ? fmtPct(a.cited / a.tested, 0) : null}
        delta={a?.compare ? rel(a.compare.cited.now, a.compare.cited.before) : null}
      />
      <Tile label="AI Overviews citing you" value={ai.checks.length ? `${overviewCited} of ${shown.length}` : null} />
      <Tile label="AI visits" value={traffic ? fmtNum(traffic.current.aiSessions) : null} delta={traffic?.change.aiSessions} />
      <Tile label="Live reads" value={bots.installed ? fmtNum(bots.current.liveReads) : null} delta={bots.installed ? bots.change.liveReads : null} />
      <Tile label="Crawler hits" value={bots.installed ? fmtNum(bots.current.aiHits) : null} delta={bots.installed ? bots.change.aiHits : null} />
    </>
  );
}

const CHANNELS = [
  ["Organic search", ["organic"]],
  ["AI assistants", ["ai"]],
  ["Direct", ["direct"]],
  ["Other sources", ["referral", "social", "other"]],
];

function TrafficTiles({ summary }) {
  const { traffic } = summary;
  const sum = (groups, keys) => keys.reduce((acc, k) => acc + (groups?.[k]?.sessions || 0), 0);
  return (
    <>
      <Tile label="Visits" value={traffic ? fmtNum(traffic.current.sessions) : null} delta={traffic?.change.sessions} />
      <Tile
        label="Engaged"
        value={traffic ? fmtPct(traffic.current.engagedRate, 0) : null}
        delta={traffic?.previous?.engagedRate != null && traffic?.current?.engagedRate != null ? (traffic.current.engagedRate - traffic.previous.engagedRate) * 100 : null}
        absolute
      />
      {CHANNELS.map(([label, keys]) => {
        const cur = traffic?.groups?.current;
        const now = sum(cur, keys);
        return (
          <Tile
            key={label}
            label={label}
            value={cur ? fmtNum(now) : null}
            delta={cur ? rel(now, sum(traffic.groups.previous, keys)) : null}
          />
        );
      })}
    </>
  );
}

/** The tiles on top; one set per view. */
export default function Scorecard({ summary, view }) {
  return (
    <Tiles>
      {view === "ai" ? <AiTiles summary={summary} /> : view === "traffic" ? <TrafficTiles summary={summary} /> : <SearchTiles summary={summary} />}
    </Tiles>
  );
}
