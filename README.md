# hellsdj 🎧

Pick a BPM and get an endless DJ mix: random songs at that tempo, beat-matched and crossfaded into each other.

<p align = "center"> 
  <img src="screenshots/hellsdj_preview.png" alt="Screenshot of hellsdj" width="500">
</p>

## Quick Start

Needs Node 23.6 or newer.

[Fork this repo](https://github.com/om-arya/hellsdj/fork), then clone your fork and start it:

```
git clone https://github.com/YOUR-USERNAME/hellsdj.git
cd hellsdj
npm install
npm run map:add -- --artist "Artist 1" "Artist 2" "Artist 3"
npm run dev
```

The song database starts empty, and `map:add` fills it from Deezer. The more artists you add, the more varied the mix.

Open http://localhost:3000, choose a BPM, and press play.

## Usage

### + Adding songs

Keep the `--` before any flags. Each command takes one or more names, and asks when a name is unclear.

```
npm run map:add -- "Title - Artist"
npm run map:add -- --artist "Artist"
npm run map:add -- --album "Title - Artist"
npm run map:add -- --search "tech house" --year 2020-2024 --popularity known
```

`--search` collects songs from Deezer playlists that match your words, then shows them and asks before adding. All of its filters are optional:

| Filter | Meaning |
| --- | --- |
| `--year 2020-2024` | Release year. `2020` and `2020-` also work. |
| `--popularity known` | `hits` (Deezer score of 700,000 or more), `known` (200,000 to 700,000) or `underground` (below 200,000). Join multiple with commas. |
| `--bpm 120-130` | Measured tempo. |
| `--per-artist 3` | Most songs from one artist. The default is 3. |
| `--limit 50` | How many new songs to find. The default is 50. |

Artists and searches only add originals and remixes (no slowed, sped-up, etc.). Songs and albums you name are added in any version. When a song has an explicit version, that one is used, and the clean version is excluded.

### - Removing songs

```
npm run map:remove -- "Title - Artist"
npm run map:remove -- --artist "Artist"
npm run map:remove -- --album "Title - Artist"
npm run map:remove -- --search "words" --year 2010-2015
```

Each one lists the songs and asks first. `--search` looks through your own database here; give at least one of: words, `--year`, `--popularity`, and `--bpm`. `--artist` includes both songs by the artist and features they're on.

### ↔ Using another database

```
npm run db -- init --name techno
DB=techno npm run map:add -- "Title - Artist"
DB=techno npm run dev
```

`init` creates an empty `data/techno.db`, or `data/hellsdj.db` without `--name`.

## License

[MIT](LICENSE)
