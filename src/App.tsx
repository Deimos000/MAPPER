/**
 * The shell: three screens, and one rule about which one is showing.
 *
 * ## Navigation is derived, not stored
 *
 * There is no `screen` state here. The match IS the navigation:
 *
 *   no match            -> the home screen
 *   match, active       -> play
 *   match, complete/dead-> the results
 *
 * A `useState<Screen>` alongside `match` would be a second copy of the same
 * fact, and the two would disagree the first time the store ended a match from
 * somewhere this component was not watching.
 *
 * The single exception is `viewResults`, and it exists for a reason no derived
 * value can express: when the last round of a match is graded, the store marks
 * the match finished IMMEDIATELY — correctly, since it is finished — but the
 * player is at that moment looking at the reveal of the round they just drew,
 * with the truth painted next to their line. Cutting straight to a results
 * table would throw away the most valuable half-second in the game. So a
 * finished match with a reveal still on screen stays on the play surface until
 * the player presses "See results", which is the one piece of genuinely local
 * intent in this component.
 *
 * ## Boot
 *
 * The geodata is several megabytes, and the home screen needs none of it — so
 * the menu renders immediately with Play disabled rather than holding a
 * spinner in front of a screen that is ready. A failed load is still a
 * full-screen error: with no data there is no game, and an empty map with a
 * prompt card over it looks like a broken game rather than a failed download.
 */

import { useCallback, useEffect, useState } from 'react';

import type { MatchConfig } from '@/game/match';
import { useGameStore } from '@/game/store';
import { HomeScreen } from '@/ui/app/HomeScreen';
import { PlayScreen } from '@/ui/app/PlayScreen';
import { ResultsScreen } from '@/ui/app/ResultsScreen';
import { useFirstRun } from '@/ui/app/useFirstRun';
import { ErrorScreen, LoadingScreen } from '@/ui/components/BootScreens';
import { IntroDialog } from '@/ui/components/IntroDialog';

export default function App() {
  const phase = useGameStore((state) => state.phase);
  const round = useGameStore((state) => state.round);
  const error = useGameStore((state) => state.error);
  const data = useGameStore((state) => state.data);
  const stats = useGameStore((state) => state.stats);
  const match = useGameStore((state) => state.match);
  const init = useGameStore((state) => state.init);
  const newRound = useGameStore((state) => state.newRound);
  const startMatch = useGameStore((state) => state.startMatch);
  const abandonMatch = useGameStore((state) => state.abandonMatch);
  const reset = useGameStore((state) => state.reset);
  const { showIntro, dismissIntro, openIntro } = useFirstRun();

  const [viewResults, setViewResults] = useState(false);

  // Safe under StrictMode's double-invoke: `init` shares its in-flight promise
  // and returns immediately once the data is loaded.
  useEffect(() => {
    void init();
  }, [init]);

  const matchStatus = match?.status ?? null;

  // A new match — a rematch, a friend's code, anything — puts the player back
  // on the map. Without this the results screen would still be "acknowledged"
  // and the next match would end straight into it.
  useEffect(() => {
    if (matchStatus === 'active' || matchStatus === null) setViewResults(false);
  }, [matchStatus]);

  const handleStart = useCallback(
    (config: MatchConfig) => {
      setViewResults(false);
      startMatch(config);
    },
    [startMatch],
  );

  const handleQuit = useCallback(() => {
    setViewResults(false);
    abandonMatch();
  }, [abandonMatch]);

  /**
   * Two different failures land in the same place. If the geodata never
   * arrived, retrying means loading it again; if it arrived but the generator
   * could not build a round from the match's settings, the data is fine and
   * what needs retrying is the round.
   */
  const retryBoot = useCallback(() => {
    if (useGameStore.getState().data === null) {
      void init();
    } else {
      newRound();
    }
  }, [init, newRound]);

  const screen = (() => {
    if (data === null && error !== null) {
      return <ErrorScreen message={error} onRetry={retryBoot} />;
    }

    if (match === null) {
      return (
        <HomeScreen
          stats={stats}
          ready={data !== null}
          onStart={handleStart}
          onShowIntro={openIntro}
          onResetSession={reset}
        />
      );
    }

    const finished = match.status !== 'active';
    // See the header: a finished match keeps the reveal until it is dismissed.
    const holdOnReveal = finished && !viewResults && phase === 'revealed' && round !== null;

    if (finished && !holdOnReveal) {
      return (
        <ResultsScreen
          match={match}
          onRematch={handleStart}
          onNewMatch={handleStart}
          onHome={handleQuit}
        />
      );
    }

    if (round === null) {
      return error !== null ? (
        <ErrorScreen message={error} onRetry={retryBoot} />
      ) : (
        <LoadingScreen />
      );
    }

    /**
     * `finished` alone, and deliberately not "index + 1 >= total": the store
     * advances the index as soon as a round is graded, so a look-ahead here
     * would label the forward button "See results" on the reveal of the
     * SECOND-TO-LAST round. The match's own status is the fact.
     */
    const lastRound = finished;

    return (
      <PlayScreen
        round={round}
        phase={phase}
        match={match}
        lastRound={lastRound}
        onNext={() => {
          if (useGameStore.getState().match?.status !== 'active') {
            setViewResults(true);
            return;
          }
          newRound();
        }}
        onQuitMatch={handleQuit}
        onShowIntro={openIntro}
      />
    );
  })();

  return (
    <>
      {screen}
      <IntroDialog open={showIntro} onDismiss={dismissIntro} />
    </>
  );
}
