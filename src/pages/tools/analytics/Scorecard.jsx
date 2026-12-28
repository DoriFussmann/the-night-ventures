import React from "react";
import { Tile, Tiles } from "./parts";
import { fmtNum, fmtPct, fmtPosition } from "./format";

const rel = (current, previous) => (previous > 0 ? (current - previous) / previous : null);

function SearchTiles({ summary, metric, onMetric }) {
  const pick = (id) => (onMetric ? { onSelect: () => onMetric(id), selected: metric === id } : {});
  const { gsc, bing, traffic } = summary;
  const organic = traffic?.groups?.current?.organic;
  const prevOrganic = traffic?.groups?.previous?.organic;
  return (
    <>
      <Tile label="Google clicks" {...pick("google_clicks")} info="Clicks from Google results to the site, from Search Console, added up over the range. Search Console runs two to three days behind. The badge compares with the same number of days just before." value={gsc ? fmtNum(gsc.current.clicks) : null} delta={gsc?.change.clicks} />
      <Tile label="Google impressions" {...pick("google_impressions")} info="Times a page of the site showed in Google results, at any position. From Search Console. The badge compares with the same number of days just before." value={gsc ? fmtNum(gsc.current.impressions) : null} delta={gsc?.change.impressions} />
      <Tile label="Google CTR" {...pick("google_ctr")} info="Google clicks ÷ Google impressions. The badge is the relative change against the same number of days just before." value={gsc ? fmtPct(gsc.current.ctr) : null} delta={gsc?.change.ctr} />
      <Tile label="Google position" {...pick("google_position")} info="Average position in Google results, weighted by impressions. Lower is better: the badge is the change in positions, green when it went down." value={gsc ? fmtPosition(gsc.current.position) : null} delta={gsc?.change.position} invert absolute />
      <Tile label="Bing clicks" {...pick("bing_clicks")} info="Clicks from Bing results to the site, from Bing Webmaster Tools. The badge compares with the same number of days just before." value={bing ? fmtNum(bing.current.clicks) : null} delta={bing?.change.clicks} />
      <Tile
        label="Organic visits"
        {...pick("organic_visits")}
        info="GA4 sessions in the Organic Search channel: all search engines, not only Google and Bing. The badge compares with the same number of days just before."
        value={organic ? fmtNum(organic.sessions) : null}
        delta={organic ? rel(organic.sessions, prevOrganic?.sessions || 0) : null}
      />
    </>
  );
}

// AI bot requests that are not live reads: indexing and training.
const background = (b) => Math.max(0, (b?.aiHits || 0) - (b?.liveReads || 0));

function AiTiles({ summary, metric, onMetric }) {
  const pick = (id) => (onMetric ? { onSelect: () => onMetric(id), selected: metric === id } : {});
  const { traffic, bots, ai } = summary;
  const a = ai.answers;
  const shown = ai.checks.filter((c) => !c.error && c.has_ai_overview);
  const overviewCited = shown.filter((c) => c.cited).length;
  return (
    <>
      <Tile
        label="Named in answers"
        {...pick("named")}
        info="Prompts whose answer names your brand ÷ prompts tested, in Prompt Tests. A prompt counts if any of its runs names you. The badge compares the latest test cycle with the one before, on prompts run in both."
        value={a ? fmtPct(a.named / a.tested, 0) : null}
        delta={a?.compare ? rel(a.compare.named.now, a.compare.named.before) : null}
      />
      <Tile
        label="Cited as a source"
        {...pick("cited")}
        info="Prompts whose answer links to your site as a source ÷ prompts tested, in Prompt Tests. A prompt counts if any of its runs cites you. The badge compares the latest test cycle with the one before."
        value={a ? fmtPct(a.cited / a.tested, 0) : null}
        delta={a?.compare ? rel(a.compare.cited.now, a.compare.cited.before) : null}
      />
      <Tile
        label="Google AI Overview"
        {...pick("overviews")}
        info="Of your core keywords where Google showed an AI Overview at the last check, how many cite your site. Checked once a week with the daily sync, and on Check now. Keywords with no Overview or a failed check are left out."
        value={ai.checks.length ? `${overviewCited} of ${shown.length}` : null}
      />
      <Tile label="AI visits" {...pick("ai_visits")} info="GA4 sessions that arrived from an AI assistant (ChatGPT, Perplexity, Gemini, Claude and others). The badge compares with the same number of days just before." value={traffic ? fmtNum(traffic.current.aiSessions) : null} delta={traffic?.change.aiSessions} />
      <Tile
        label="Live AI reads"
        {...pick("live_reads")}
        info="Times an assistant fetched one of your pages to answer someone right now (for example ChatGPT-User). Counted by the crawler tracking on the site. The badge compares with the same number of days just before."
        value={bots.installed ? fmtNum(bots.current.liveReads) : null}
        delta={bots.installed ? bots.change.liveReads : null}
      />
      <Tile
        label="AI indexing + training"
        {...pick("crawler_hits")}
        info="Requests from AI bots building a search index (for example OAI-SearchBot, PerplexityBot) or collecting training data (for example GPTBot). Live AI reads are not included; they have their own tile. Ordinary search-engine crawlers are left out. The badge compares with the same number of days just before."
        value={bots.installed ? fmtNum(background(bots.current)) : null}
        delta={bots.installed ? rel(background(bots.current), background(bots.previous)) : null}
      />
    </>
  );
}

const CHANNELS = [
  ["organic", "Organic search", ["organic"], "GA4 sessions in the Organic Search channel."],
  ["ai", "AI assistants", ["ai"], "GA4 sessions that arrived from an AI assistant, whatever channel GA4 put them in."],
  ["direct", "Direct", ["direct"], "GA4 sessions with no known source: a typed address, a bookmark, or a link that passes no referrer."],
  ["other", "Other sources", ["referral", "social", "other"], "GA4 sessions from referral links, social, email, paid and anything else. Visits minus the three tiles before this one."],
];

function TrafficTiles({ summary, metric, onMetric }) {
  const pick = (id) => (onMetric ? { onSelect: () => onMetric(id), selected: metric === id } : {});
  const { traffic } = summary;
  const sum = (groups, keys) => keys.reduce((acc, k) => acc + (groups?.[k]?.sessions || 0), 0);
  return (
    <>
      <Tile label="Visits" {...pick("visits")} info="GA4 sessions from every source. The badge compares with the same number of days just before." value={traffic ? fmtNum(traffic.current.sessions) : null} delta={traffic?.change.sessions} />
      <Tile
        label="Engaged"
        {...pick("engaged")}
        info="Engaged sessions ÷ sessions, as GA4 counts them: a visit of 10 seconds or more, with 2 or more page views, or with a key event. The badge is the change in percentage points."
        value={traffic ? fmtPct(traffic.current.engagedRate, 0) : null}
        delta={traffic?.previous?.engagedRate != null && traffic?.current?.engagedRate != null ? (traffic.current.engagedRate - traffic.previous.engagedRate) * 100 : null}
        absolute
      />
      {CHANNELS.map(([id, label, keys, info]) => {
        const cur = traffic?.groups?.current;
        const now = sum(cur, keys);
        return (
          <Tile
            key={id}
            label={label}
            {...pick(id)}
            info={`${info} The badge compares with the same number of days just before.`}
            value={cur ? fmtNum(now) : null}
            delta={cur ? rel(now, sum(traffic.groups.previous, keys)) : null}
          />
        );
      })}
    </>
  );
}

/** The tiles on top; one set per view. A tile is a button: `metric` is the one on the chart below. */
export default function Scorecard({ summary, view, metric, onMetric }) {
  const Set = view === "ai" ? AiTiles : view === "traffic" ? TrafficTiles : SearchTiles;
  return (
    <Tiles>
      <Set summary={summary} metric={metric} onMetric={onMetric} />
    </Tiles>
  );
}
