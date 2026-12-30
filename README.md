# Games

The hub at https://sahilkoditkar.github.io/games/ and the leaderboard shared by every game.

| File | What it is |
|---|---|
| `index.html` | The hub page. The game list is the `GAMES` array near the bottom. |
| `scores.js` | The leaderboard script each game loads. |
| `setup.sql` | The Supabase database: tables, rules and the list of boards. |
| `covers/` | One 960x600 image per game. |

## Archive a game

Add `archived: true` to its line in `GAMES` in `index.html`. It becomes a small card at the end
with an Archived badge and stays playable. Delete the flag to bring it back.

## Turn the leaderboards on

1. Create a free project at https://supabase.com.
2. In its Authentication settings, allow **anonymous sign-ins**.
3. Open the SQL Editor, paste all of `setup.sql` and run it.
4. Copy the project URL and the **publishable** key into the top of `scores.js`.

The publishable key is meant to be public. Never put the secret (or `service_role`) key in this repo.

## Connect a game

Add its boards to the list at the end of `setup.sql` and run the file again. Then, in the game:

```html
<script src="/games/scores.js"></script>
```

```js
// When a run ends. Points, or milliseconds on a timed board.
window.Scores?.submit('roadway', 412, 'meadow');

// From a "Leaderboard" button. Also lets the player set their name.
window.Scores?.open('roadway', 'meadow');
```

`?.` keeps the game working if the script did not load. `submit` never throws; scores that
could not be sent are kept in the browser and sent next time.

`/games/scores.js` only exists on `sahilkoditkar.github.io`, so leaderboards are off when a
game runs from another address, such as a local server.

## Rules and limits

- Players can add scores and read boards. They cannot edit or delete anything.
- Each board refuses values outside its `min_value` and `max_value`, and each player is
  limited to 10 scores a minute.
- Games run in the player's browser, so a determined person can still send a believable fake
  score. To remove one, delete its row from `scores` in Supabase, or delete the user to
  remove everything they sent.
- Names are not unique and are not filtered for bad language.
- Supabase pauses free projects that go unused for about a week. The games keep working;
  resume the project from its dashboard.
