# hellsdj

Pick a BPM and get an endless DJ mix: random songs at that tempo, beat-matched and crossfaded into each other.

## Usage

Needs Node 23.6 or newer.

```
npm install
npm run map:add -- "Artist 1" "Artist 2" "Artist 3"
npm run dev
```

The song database starts empty, and `map:add` fills it from Deezer. The more artists you add, the more varied the mix.

Open http://localhost:3000, choose a BPM, and press play.

## License

[MIT](LICENSE)
