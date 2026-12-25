# DrawMapWeb2_Names

DrawMap Names2 in a web browser: the browser copy of DrawMapPC2_Names, the simplified DrawMap for
first names, and the replacement for DrawMapWeb_Names. It reads `DrawMap_Names2.cfg` (or
`DrawMap_Names2.txt`) and has the names tools of the Windows program and the whole Tools menu of DrawMapWeb2:

- **Name**, **Least popular**, **Most popular**, **Compare names**, **Birth year**, **Starts / Ends with**,
  **Rising / Falling**, **New / Vanished** and **Top name by state**, in the drop-down list **Names ▾** on the map at its
  upper left corner (see [First names](#first-names-names_file) below)
- Full Extent, Zoom In, Zoom Out, the pan buttons, &lt;Prev and Next&gt;, Window (zoom to a window)
  and Drag; the mouse wheel zooms and dragging moves the map
- **Tools ▾**:
  1. Shortcuts…
  2. ID; Measure ▸ (Distance, Area by polygon)
  3. Find ▸ (Address…, Street…, Intersection…, Lat-Lon…); Show ▸ (Lat-Lon, Elevation, Google ▸ Map and Street View,
     Area within time limit, Area by time rings, Counts within a box); Route ▸ (Start-Stop, Multi-Stop)
  4. MapTips ▸ (when a layer has `LAYERn_MAPTIP`), Bookmarks…, Markups… and Save or Print Map…
- the legend, with a check box, a MapTip button and a fold arrow for each layer (drag a row to
  change the drawing order), the scale bar, the scale box (`1" = 4,990 ft`, or `1" = 2.5 mi`
  above 5,280 ft; the scale settings are always in feet), the north arrow and Rotate
- the map view, bookmarks and layer choices are remembered in this browser

An entry is gray when the map has nothing for it. With the US data these are Address, Street and Intersection (no layer has
their settings), Elevation (no contour layer), and Route and the two time areas (no road network). They work with your own data
that has them, as in [DrawMapWeb2](https://github.com/geomaticsLLC/DrawMapWeb2). Find ▸ Lat-Lon takes any latitude up to
90 and any west longitude.

It is published at **https://geomaticsllc.github.io/DrawMapWeb2_Names/**. The US data opens straight away with
`https://geomaticsllc.github.io/DrawMapWeb2_Names/?data=us`.

The version for phones and tablets is DrawMapPhone2_Names,
https://geomaticsllc.github.io/DrawMapPhone2_Names/?data=us. It reads the data of this site, so after a change in
`data/us/` run its `tools/make-manifest.ps1` and publish it too.

`data/us/` holds the same US data as DrawMapWeb_Names, with its own `DrawMap_Names2.txt`; open it with
**Show the US data** on the start page or `?data=us`. Your own data opens with **Open Folder…** (a folder
on your own computer that holds the configuration file and the files it names). After changing a file in `data/us/`,
run `tools/make-packed.ps1` (when it is a Shape file) and `tools/make-manifest.ps1`, then `tools/set-version.ps1`. Then push. Anything in `data/` can be
downloaded by anyone.

The states (the layer with `LAYERn_NAMES_FILE`, 1 MB) are downloaded first; the map is then on the screen and every button
works. The other layers follow one after another, those the map shows first and the smallest first, and layers that are
turned off or drawn only when zoomed in (`LAYERn_MAX_SCALE`, here the small streams) last. Until then the status bar says
`loading...` for them. They wait while the names are being read. Without a `NAMES_FILE`, only the layers with
`LAYERn_MAX_SCALE` come later.

The files are kept in the browser (`js/keep.js`), so a later visit does not download them again. `data/us/files.json`,
which is always asked for again, has a hash of each file; a file whose hash has changed is downloaded again. The browser may
remove the kept files when room is short, and Safari removes them after about a week without a visit; they are then
downloaded again. DrawMapPhone2_Names shares the same copies in the same browser.

## First names (NAMES_FILE)

```
LAYER1=C:\GIS_Data\SampleShapeFiles\cb_2025_us_state_500k.shp
LAYER1_NAMES_FILE=C:\GIS_Data\SampleShapeFiles\COMBINED-Sorted.txt.gz
LAYER1_NAMES_FIELD=STATE
```

| Setting | Meaning |
|---|---|
| `LAYERn_NAMES_FILE` | A text file, or the same file packed with gzip (`.gz`), with one record per line, `STATE,SEX,YEAR,NAME,COUNT`: a 2-letter state, `M` or `F`, the year, the name and the number of babies. Only the file name counts: it is looked for in the opened folder and its subfolders. One layer only, a polygon layer. |
| `LAYERn_NAMES_FIELD` | The layer's field with the 2-letter state (default `STATE`). |

The file is read once a visit, the first time an entry of the **Names ▾** list is chosen.

A check mark in the list shows which windows are open; choosing that entry again closes its window. Esc, or a click beside
the list, closes the list. It is gray when no layer has a `NAMES_FILE`.

**Name** opens the First Name window: a name (spellings joined with `+` are added together), Girls or
Boys, the years (2000 to 2025 at first) and what to shade by: Number of babies (at first), Babies per 10,000 or
Rank in the state. **Show** shades the states light to dark and opens the trend chart with the state
at the center of the map. The chart follows the map to the state now at the center, until you click a
state: then it holds the states you click, up to six, and a click on one of them takes it off. Its key
gives each state's babies in the years shown, for example `TX (1,234)`. **Clear** empties it and **Save CSV…** downloads the
figures. Drag its lower right corner to resize it. Resting the mouse on a state shows its figures.

**Least popular** and **Most popular** list every name with its number of babies, the fewest or the most
first, for the years in the list's own boxes. They start as the years of the First Name window, and a change
in one is made in the other, so a name's map and chart have the years of its count. The list starts with the state at the center of the
map (All, the states added together, where there is none). A click on a name, or the arrow keys, shows it on the map with its trend chart,
which then has the list's state, or one line for all the states added together (All). **Show** in the First Name window
goes back to the state at the center of the map.
**Name** above the list sorts it by name, A to Z, and a second click Z to A; **Count** sorts it by the counts, and a second click reverses that.
Typing letters goes to the next name that starts with them. The same entry again, Cancel or Esc closes the window.

**Compare names** puts two girls' or two boys' names in one chart, a line for each, for a state or for all the states
added together (All). It starts with the state at the center of the map. The key gives each name's babies in the
years chosen, which are the same years as in the other windows. The map does not change.

**Birth year** tells when the people with a name were born, and so about how old they are, for all the states together (All,
at first) or one state. The chart has every year in the file, with the middle half of the babies in a pale band, and the
text gives those years, the ages this year, the middle year and the year with the most. The file has only births, so
people who have died count too. The map does not change.

**Starts / Ends with** lists the names that start with some letters, end with some, or both, with their babies and
their share of all the girls or boys. The list changes as you type. **Show** (or Enter) shades the map and draws the trend
chart for all of them, added together as if they were one name; a click on a name shows only that one. Together they are
called `Mar*`, `*lyn` or `Mar*n`, which can also be typed in the Name, Compare names and Birth year windows.

**Rising / Falling** lists the names that gained or lost the most from the first year to the last, the biggest change
first, for a state (at first the one at the center of the map) or All. Each row has the name's babies in the two years
and the change in babies per 10,000 girls or boys, so years and states with more births compare fairly. `<5` means
fewer than 5 babies, not in the file; it counts as zero. **Name** and **Change** above the list sort it, and a second
click reverses the order. A click on a name shows its map and trend chart, as in the other lists.

**New / Vanished** lists the names whose first year in the file (**New**), or last (**Vanished**), is one of the years
chosen, for a state or All, with that year and their babies in all the years, the most first. Names already there in the
file's first year are not new, and names still there in its last year have not vanished. A name given to fewer than 5
babies in a state in a year is not in the file, so a vanished name may only have become rare.

**Top name by state** colors each state by its most popular girls' or boys' name in one year and writes the name on it.
The slider, or the **Year** drop-down list above it, picks the year, any year in the file. The names that are first in the most states, up to eight, have a color
each, which they keep from year to year; the others are gray. The legend gives the number of states for each. A name is written
only where it fits, so zoom in to see more of them. Resting the mouse on a state shows its first five names. It starts with the last
year of the other windows, but its slider does not change their years. **Name** ends it, and it ends Name, since both color the map.

A name given to fewer than 5 babies in a state in a year is not in the Social Security file, so the
counts leave those out, and gray states are "fewer than 5", not 0.

## The roads, simplified for the web

`C:\GIS_Data\SampleShapeFiles\US_Major_Roads.shp` is 225.7 MB, too big for GitHub (100 MB per file)
and slow to download. `US_Major_Roads_Web.shp` beside it is the same roads with the lines simplified
by the Douglas-Peucker algorithm at 5 meters, made with the Windows program's own command:

```
DrawMapPC2_Names.exe /simplify US_Major_Roads.shp US_Major_Roads_Web.shp 5m
```

Every point of the original line is within 5 m of the simplified one. Vertices that lines share
(144,688 where roads meet or cross) are kept in all of them or dropped in all, so roads still meet
exactly. It is 40.1 MB (2.0 million points of the 13.6 million, 14.8%). The records, the .dbf, .prj,
.cpg and .colors files are the same, so the road colors, widths and MapTips do not change. At
1" = 3,580 ft the two look the same.

`US_Small_Streams_Web.shp` is the small streams done the same way at 20 meters (`20m`): 72.0 MB
instead of 137.2 MB (4.1 million points of 8.2 million, 50%; 91,657 shared vertices kept joined).
These streams come from 1:1,000,000 maps, whose points are already far apart, so 5 m removed only
20% (110.6 MB, still too big); their own accuracy is a few hundred meters, so 20 m loses nothing
real. Tried: 10 m 91.8 MB, 30 m 61.4 MB, 50 m 49.7 MB. At 1" = 14,300 ft (2.7 mi) the two look the same.
`/simplify` is described in DrawMap ReadMe.docx (SIMPLIFYING A SHAPE FILE); its summary has only
counts and sizes, and it checks its own output.

`data/us/DrawMap_Names2.txt` is the web copy of `DrawMap_Names2.CFG`: the same settings, but `LAYER2`
names `US_Major_Roads_Web.shp`, `LAYER5` `US_Small_Streams_Web.shp` and `LAYER1_NAMES_FILE`
`COMBINED-Sorted.txt.gz`, and the two corner lines are on, around the 48 states.

For the roads, 2 m would give about 57 MB, 10 m 31 MB and 20 m 25 MB. After making a new copy, put
it in `data/us/` too, run `tools/make-manifest.ps1` and `tools/set-version.ps1`, and push.

The names file `COMBINED-Sorted.txt` (137.8 MB) is too big as well, so the web copy reads
`COMBINED-Sorted.txt.gz` beside it: the same file packed with gzip (`gzip -9`), 27.6 MB. It unpacks
to exactly the original, so the figures are the same (the 459-figure test against DrawMapPC_Names
matched again), and it is read as fast (about 3 s). Any `NAMES_FILE` that starts with the gzip bytes
is unpacked as it is read, with the browser's own `DecompressionStream`; a plain text file still
works. After a new Social Security file, make the .gz again with any gzip tool (for example 7-Zip,
format gzip).

`COMBINED-Sorted.txt.gz.namesz` (9.3 MB) is a compact copy of the same figures, and the page reads that instead: a third
of the download, and read in about 0.1 s. After a new names file, run `tools/make-names-packed.ps1` to make it again, then
`tools/make-manifest.ps1` here and in DrawMapPhone2_Names. If it is missing, or was made from another names file, the page
reads the names file itself.

The names come from the Social Security Administration: *Baby Names from Social Security Card
Applications – Data by State and District of Columbia*, `namesbystate.zip` from
https://www.ssa.gov/oact/babynames/state/namesbystate.zip (also listed on data.gov), one file per
state with lines `STATE,SEX,YEAR,NAME,COUNT`. They are joined and sorted into
`COMBINED-Sorted.txt`. A name given to fewer than 5 babies in a state in a year is not in the file.

### Keyboard shortcuts

Windows and web (each key does what its button does, and nothing while that button is grayed
out; keys are ignored while you type in a box, or with Ctrl or Alt held down). The tooltips
show the key too.

**Tools ▾ → Shortcuts…** (the first entry), or the `?` key, opens this list in a small window that
stays open while you use the map: opening it does not end the tool that is on, and the keys keep
working while it is open. Move it by its title bar; it opens
again where you left it, also the next time (Windows: `DrawMap_Shortcuts.txt` in `WORKING_FOLDER`;
web: this browser). **Cancel**, choosing Shortcuts… again, or `?` closes it.

| Key | Does |
|---|---|
| `F` | Full Extent |
| `+` or `=` | Zoom In |
| `-` | Zoom Out |
| Arrow keys | Pan left, right, up, down |
| `P` / `N` | &lt;Prev / Next&gt; |
| `W` | Window |
| `D` | Drag |
| `I` | ID |
| `T` | MapTips: all on, or all off when any is on |
| `L` | Hide or show the legend |
| `O` | Layers back in the CFG's order (after dragging them in the legend) |
| `B` | Bookmarks… |
| `M` | Markups… |
| `Backspace` | Distance and Area by polygon: take back the last point |
| `Esc` | End the tool in use |
| `V` | Show the version in the status bar |
| `?` | Open or close the Shortcuts list |

## Privacy

The page is plain HTML and JavaScript and has no server. When you open a folder, your browser
reads the files on your own computer. Nothing is uploaded. The repository holds only the program.

## Using it

1. Put `DrawMap_Names2.cfg` in the folder that holds your Shape files, or in a folder
   above them. Some browsers don't show .cfg files to web pages. If the page says it can't find
   the file, rename it `DrawMap_Names2.txt` (a .txt file whose name starts with
   `DrawMap` is accepted).
2. Open the page and click **Open Folder…**, then choose that folder. The browser asks you to
   let the site view the files.
3. Edge and Chrome remember the folder. On the next visit the map opens straight away, or
   after one click on **Open "folder" again**. If Chrome offers **Allow on every visit**,
   choose it so it doesn't ask again.

Firefox and Safari work too, but they can't remember the folder, so you choose it each time.

### Differences from the Windows DrawMap

| Setting or feature | Web version |
|---|---|
| `LAYERn=` paths | Only the file name is used. The file is looked for in the opened folder and up to 3 levels of subfolders. |
| `WORKING_FOLDER` and `LAYERn_CREATE_SIDX` | Accepted, but ignored. |
| `.sidx` spatial index files | Not needed. ID finds the record number directly and reads only that record from the .DBF file. |
| Version (key `V`, in the status bar) | The date and hour the release was published, for example `20261220:08` (`YYYYMMDD:HH`); a second release in the same hour ends in `.1`, the next in `.2`. The Windows version shows the date and hour the program was built, for example `20261220:08`, which changes with every compile that has a change (`.1`, `.2` in the same hour). |

All the other settings work the same way: symbol type (`DOT`, `SQUARE`, `TRIANGLE`,
`DIAMOND`, `CROSS` or `STAR` for points), size and color,
`MAP_BACKGROUND_COLOR`, and `LOWER_LEFT_LAT_LON` / `UPPER_RIGHT_LAT_LON` (leave both out to
draw the whole files).

### Drawing order (LAYER_ORDER_BOTTOM_TO_TOP)

Which layer is drawn on top can be set whatever its LAYERn number (Windows, web and the phone
version):

```
LAYER_ORDER_BOTTOM_TO_TOP=10,8,3,7,4,5,2,1,6,9
```

| Setting | Meaning |
|---|---|
| `LAYER_ORDER_BOTTOM_TO_TOP` | The layer numbers in drawing order, separated by commas: the first is drawn first, at the bottom, each later one over the ones before it, and the last on top. Here LAYER10 (the contours) is drawn first, under everything, and LAYER9 (the geodetic control points) last, on top. |

- The LEGEND lists the layers in the reverse order they are drawn. The layer on top of the
  Legend list is drawn last, topmost. The layer at the bottom of the Legend list is drawn first,
  bottommost. With the example the legend reads, from the top: LAYER9, LAYER6, LAYER1, LAYER2,
  LAYER5, LAYER4, LAYER7, LAYER3, LAYER8, LAYER10.
- The LAYERn numbers themselves do not change: the other settings still use them, and the status
  bar counts still list LAYER1 first.
- A layer left out of the list is drawn first, under the listed layers (the highest number
  first), so it is at the bottom of the legend. A number above `NUM_LAYERS_TO_DISPLAY` is
  skipped, and a number listed twice counts once; anything that is not a layer number is an error.
- Without the line the highest-numbered layer is drawn first, so LAYER1 is on top and the legend
  lists LAYER1 first.
- You can also drag a layer up or down in the legend; that order is kept in the browser until
  this line changes, and the `O` key goes back to it.
- Street labels are still drawn over every layer.

### Filled polygons (FILL_COLOR)

Polygon layers are drawn as outlines unless they have a fill color (both versions):

```
LAYER3_FILL_COLOR=LIGHT GREEN
LAYER3_FILL_OPACITY=40
```

| Setting | Meaning |
|---|---|
| `LAYERn_FILL_COLOR` | Fill color, written like `SYMBOL_COLOR` (a name, `#RRGGBB` or `R,G,B`). Polygon layers only. The outline is still drawn on top in `SYMBOL_COLOR`, and holes (a lake inside a town) stay empty. |
| `LAYERn_FILL_OPACITY` | How solid the fill is, in percent: 100 = solid (the default), 40 = see-through. |

A fill hides the layers drawn under it, so put a filled layer early in
`LAYER_ORDER_BOTTOM_TO_TOP` (near the bottom of the legend). Without that line lower layer
numbers are drawn on top, so a filled layer is usually the last one.

### Colors by value (COLOR_FIELD)

Points, lines and polygons can be colored by the value of one of the layer's .DBF fields (all
versions). Use `COLOR_VALUES` for single values, text or numbers:

```
LAYER3_COLOR_FIELD=PARTY
LAYER3_COLOR_VALUES=D:BLUE:Democrat, R:RED:Republican, I:GREEN:Independent
LAYER3_FILL_OPACITY=40
```

or `COLOR_RANGES` for ranges of numbers:

```
LAYER1_COLOR_FIELD=ELEV
LAYER1_COLOR_RANGES=0-100:BLUE, 100-500:GREEN, 500-1000:ORANGE, 1000+:RED
```

| Setting | Meaning |
|---|---|
| `LAYERn_COLOR_FIELD` | The field with the values. It needs `COLOR_VALUES` or `COLOR_RANGES` (one of them, not both). |
| `LAYERn_COLOR_VALUES` | `value:color` or `value:color:name`, separated by commas. The name is shown in the legend; without one the value is shown. The whole value must match, but capitals and extra spaces do not count, and numbers match as numbers (`1` is also `1.0`). A value or name with a comma, semicolon or colon goes in double quotes. `""` is the blank value, for example `"":GRAY:No data`. |
| `LAYERn_COLOR_SIZES_MM` | `value:millimeters`, separated by commas: a line width for some of the `COLOR_VALUES` (the others are `SYMBOL_SIZE_MM` wide), for example `INTERSTATE:0.8, US:0.5`. Each value must be one of `COLOR_VALUES`. |
| `LAYERn_COLOR_RANGES` | The ranges and their colors, separated by commas. A range includes its lower number but not its upper one, so 100 is green here. `1000+` is 1000 and over; `<0` is under 0. Ranges may not overlap. A name for the legend may follow a second colon, as in `1000+:RED:Large` (default: the range, `1000 and over`). |

Colors are written like `SYMBOL_COLOR`. Points and lines are drawn in the color. Polygons are filled
with it, as solid as `FILL_OPACITY` says, and keep their outline in `SYMBOL_COLOR`.

Features with any other value keep the layer's own colors (polygons: `FILL_COLOR`, or no fill). The
legend lists the values or ranges under the layer's name, with "other" for those features. Where
points or lines cover each other, the highest range, or the last value in the list, is on top.

The Windows version writes the field's values to a small file, `<shape name>.colors`, beside the
Shape file. Copy it to the data folder with the Shape files, and the web versions read it instead
of the whole .DBF file. Without it they read the .DBF file. The values' colors, names and ranges are not in the
file, so you can change them without making it again.

### Index contours (INDEX_FIELD)

A contour layer can draw its index contours bolder, as on USGS maps (Windows, web and the phone version):

```
LAYER10_INDEX_FIELD=CONTOUR
LAYER10_INDEX_EVERY=10
LAYER10_INDEX_SIZE_MM=0.6
LAYER10_INDEX_COLOR=BROWN
```

| Setting | Meaning |
|---|---|
| `LAYERn_INDEX_FIELD` | The elevation field. Line layers only; not together with `COLOR_FIELD`. |
| `LAYERn_INDEX_EVERY` | A line whose value is a whole multiple of this number is an index contour (needed with `INDEX_FIELD`). With 2 ft contours, 10 makes every 5th line an index contour. |
| `LAYERn_INDEX_SIZE_MM` | Line width of the index contours in millimeters (default: twice `SYMBOL_SIZE_MM`). |
| `LAYERn_INDEX_COLOR` | Color of the index contours (default: `SYMBOL_COLOR`). |

The legend lists **index (every 10)** and **intermediate** under the layer's name. Like
`COLOR_FIELD`, the Windows version writes the field's values to `<shape name>.colors` beside the
Shape file; copy it to the web data folder so the web version need not read the whole .DBF file.

### Highlighting lines by value (HIGHLIGHT)

A layer with `COLOR_FIELD` or `INDEX_FIELD` can mark some of its lines with a see-through band
under them, like a highlighter pen, for example the contours over 300 ft (Windows, web and the phone version):

```
LAYER10_HIGHLIGHT=302+:ORANGE:Over 300 ft
```

| Setting | Meaning |
|---|---|
| `LAYERn_HIGHLIGHT` | Ranges of the field's values and their band colors, written like `COLOR_RANGES`, each with an optional name for the legend after a second colon. Line and polygon layers only. |
| `LAYERn_HIGHLIGHT_SIZE_MM` | The band's width in millimeters (default 2). |
| `LAYERn_HIGHLIGHT_OPACITY` | The band's opacity, 0 to 100 percent (default 50). |

The lines keep their own colors and widths, index contours and their numbers included; each
range is a row of the legend with a band under the line sample. A range includes its lower
number, so `300+` would include the 300 ft lines, and `302+` starts above them.

How to read `LAYER10_HIGHLIGHT=302+:ORANGE:Over 300 ft`, split at its colons:

| Part | Meaning |
|---|---|
| `302+` | The range: lines whose value is 302 or more (`+` means "and over"). |
| `ORANGE` | The band's color. |
| `Over 300 ft` | The name in the legend (optional; without it the legend shows `302 and over`). |

The 2 ft contours go 298, 300, 302 and so on, so `302+` marks only the lines above 300 ft, while
`300+` would also mark the lines at exactly 300 ft. Other ranges are written the same way:
`300-310:ORANGE:300 to 310 ft` is 300 up to but not including 310, and `<100:BLUE:Under 100 ft` is
under 100. Several ranges go on one line, separated by commas, for example
`302+:ORANGE:Over 300 ft, <20:BLUE:Under 20 ft`.

Contour files from ArcGIS often store the elevation with decimals, for example `12.00000`. The
Windows program can rewrite such a field as whole numbers, which also shrinks the .DBF file
(the Biddeford contours: 5.8 MB to 1.2 MB):

```
DrawMapPC2.exe /dbfinteger input.shp output.shp CONTOUR
```

It writes `output.dbf` and copies the `.shp`, `.shx`, `.prj` and `.cpg`; the input is not changed.
Nothing is written if any value is not a whole number. `output_dbfinteger.txt` lists only counts.

To make a big Shape file smaller, `DrawMapPC2.exe /simplify input.shp output.shp 3ft` drops
vertices that change the outline by less than the tolerance (Douglas-Peucker). Where neighboring
polygons, or lines that meet, share vertices, each shared vertex is kept in both or dropped in
both, so no gaps or overlaps open between them. The Biddeford 2 ft contours went from 190 MB to
68 MB at 3ft.

### Labels along lines (LABEL_FIELDS)

A line layer can show labels, such as street names, when you zoom in (both versions):

```
LAYER2_LABEL_FIELDS=StreetName,Suffix
LAYER2_LABEL_SCALE=500
```

| Setting | Meaning |
|---|---|
| `LAYERn_LABEL_FIELDS` | The fields that make the label, joined with spaces (`Main` + `St` = `Main St`). Line layers only. |
| `LAYERn_LABEL_SCALE` | Labels are shown when the map scale is this many feet to the inch on screen or less, that is, zoomed in at least that far (default 200). |
| `LAYERn_LABEL_POSITION` | `ABOVE` (default): just above the line. `ON_LINE`: in the line, which is left out under the text, in the line's color, as contour numbers on topographic maps. `ON_INDEX`: the same on the index contours only (needs `INDEX_FIELD`). |

Each label is black with a white halo, follows the direction of its line, sits just above it and is never upside down.

Contour numbers in the index contours:

```
LAYER10_LABEL_FIELDS=CONTOUR
LAYER10_LABEL_POSITION=ON_INDEX
```

With `ON_LINE` or `ON_INDEX` the number is centered on the line, in the line's color (the index color for index contours) with no halo, and the line has a gap under it.
To keep the map readable, some labels are left out:

- Labels go first on the longest straight stretches of line.
- A label that would overlap one already placed is left out.
- A name is not repeated within about 3 inches on the screen.
- A short or winding piece of line too short for its text gets no label.

Labels are drawn on top of every layer and are hidden with their layer in the legend. The
label texts are read once, after the map has loaded.

The Windows version writes them to a small names file, `<shape name>.labels`, beside the Shape
file (about 0.8 MB for the Maine roads, whose .DBF file is 70 MB). It is written again when the
.DBF file or `LABEL_FIELDS` changes. Copy it to the web data folder with the Shape files (and
run `tools\make-manifest.ps1`): the web version then downloads it instead of the whole .DBF file. Without it, or if it does not match the .DBF file, the web version reads the .DBF file.

### MapTips (MAPTIP)

A layer can show a small box with some of its fields when the mouse rests on one of its
features (Windows and web; the phone version, which has no mouse, shows it when a feature is tapped):

```
LAYER2_MAPTIP=STREETNAME,SUFFIX
LAYER2_MAPTIP_COLOR=WHITE
LAYER2_MAPTIP_OPACITY=78
LAYER2_MAPTIP_FIELD_NAMES=F
LAYER2_MAPTIP_COMMA=F
```

| Setting | Meaning |
|---|---|
| `LAYERn_MAPTIP` | The fields shown, separated by commas. All on one line in the box. |
| `LAYERn_MAPTIP_COLOR` | The box color, written like `SYMBOL_COLOR` (default: white, like the legend). |
| `LAYERn_MAPTIP_OPACITY` | How solid the box is, in percent (default: 78, like the legend). |
| `LAYERn_MAPTIP_SIZE` | The size of the box and its text, in percent, 50 to 300 (default: 100, the size described below). Web only: the Windows program does not have this setting. |
| `LAYERn_MAPTIP_FIELD_NAMES` | `T` shows each field as `NAME: value`; `F` shows only the values, and leaves out empty ones (default `T`). |
| `LAYERn_MAPTIP_COMMA` | `T` puts a comma between the fields; `F` only a space (default `F`). |
| `LAYERn_MAPTIP_FORMAT` | The box's own wording: each `{FIELD}` (one of the `MAPTIP` fields) is replaced by its value, for example `{RD1} & {RD2}` gives `MAIN ST & ELM ST`. It takes the place of `FIELD_NAMES` and `COMMA`. Extra spaces are dropped, and a feature whose fields are all empty gets no MapTip. A field not in `LAYERn_MAPTIP` is an error. A part in square brackets is left out when its fields are all empty: `{ROAD_CLASS}[ {ROADNUM}][, {ROADNAME}]`. `{FIELD:COMMAS}` writes a number with commas: `{POP2025:COMMAS}` gives `12,345`. |

The last six need `LAYERn_MAPTIP`; any other value than `T` or `F` is an error.

- The box shows for the nearest feature within 10 feet on the ground and goes away when the
  mouse moves off it, leaves the map or a button is pressed. Inside a polygon (such as a county or a lake) it shows anywhere; a point or line within reach comes first, and of polygons that overlap the smallest. Layers that are turned off in the
  legend show no MapTips.
- The box and its text are 1.5 times as big as in Windows and on the phone, so they are easy to read:
  the text is a little larger than the other text.
- Each legend row of a layer with MapTips has a speech-bubble button after its check box: gold
  with dots when MapTips are on, white with a red slash when they are off. A click turns them off or on.
- **Tools ▾ → MapTips ▸** lists the same layers with a check mark for each one that is on, and
  **All On** and **All Off**. The menu item is there only when a layer has `LAYERn_MAPTIP`.
- The choice is kept between sessions: in Windows in `DrawMap_MapTips.txt` in `WORKING_FOLDER`
  (one line per layer: the Shape file, a tab, then ON or OFF), on the web in this browser's local
  storage, one set per data folder.

### Zoom limits (MIN_SCALE, MAX_SCALE)

A layer can be drawn only at some map scales (Windows and web, and the phone version), for
example parcels only when zoomed in:

```
LAYER4_MAX_SCALE=2000
```

| Setting | Meaning |
|---|---|
| `LAYERn_MAX_SCALE` | Drawn only when the map shows this many feet to the inch on the screen or less (zoomed in at least that far). |
| `LAYERn_MIN_SCALE` | Drawn only at this many feet to the inch or more (zoomed out at least that far). |

Feet to the inch are measured the same way as for `LABEL_SCALE`. Outside its scales a layer is
not drawn or labelled, and ID, MapTips and Street View skip it; its check box stays as it is and
its name in the legend turns gray. Each value must be a number
greater than 0, and `MIN_SCALE` must be less than `MAX_SCALE`.

### Bookmarks (saved map views)

Use **Tools ▾ → Bookmarks…** to save a map view under a name and go back to it later. All versions have it.

- **New…** saves the map view now on the screen. Type a name and press Enter. If that name is already in use (capital letters don't count), DrawMap asks before replacing the old view. **Mark Here** saves the view under the next number and marks the center of the map with that number.
- Click a name in the list to zoom to that view. You can go back with **&lt;Prev**.
- To delete a bookmark, click its name, then **Delete**, and answer OK (Windows: Yes). On the phone, tap the **✕** next to its name, then **Delete?**.

Bookmarks are kept between sessions:

| Version | Where bookmarks are kept |
|---|---|
| Windows | `DrawMap_Bookmarks.txt` in `WORKING_FOLDER`, or in the program's folder if `WORKING_FOLDER` is not set. It is a plain text file with one bookmark per line: the name, then the lower-left and upper-right corners in longitude and latitude, separated by tabs. |
| Web | This browser's local storage. Each data folder has its own list. Another browser or computer has its own bookmarks. Clearing the browser's site data deletes them. |

### Counts within a box (COUNT_GROUP, COUNT_SUM)

**Tools ▾ → Show ▸ → Counts within a box** (Windows and web; not the phone version) counts the features
in a box you drag on the map, for each layer drawn there, and can total a number field, for
example parcels by zone with their total acres:

```
LAYER4_COUNT_GROUP=ZONE
LAYER4_COUNT_SUM=ACRES
```

| Setting | Meaning |
|---|---|
| `LAYERn_COUNT_GROUP` | One DBF field: the features in the box are also counted for each value of this field (a blank value is listed as `(blank)`). |
| `LAYERn_COUNT_SUM` | One or more number fields, separated by commas: their totals for the layer and, with `COUNT_GROUP`, for each value. A value that is not a number is left out of the totals. |

- Hold the left button down and drag the box; the list appears in the **Counts within a box** window,
  starting with the box's area. **Copy** puts the list on the clipboard.
- A feature counts when any part of it is inside the box: a point inside it, a line that enters
  it, or a polygon that overlaps it (also a box drawn wholly inside a parcel).
- Only the layers drawn on the map are counted: a layer turned off in the legend, or outside its
  zoom limits, is skipped. A layer without these settings gets a plain count.
- Each new box replaces the last one. Esc, Cancel or another tool ends Counts within a box.
- The field values are read from the .DBF file once, the first time a layer is counted.

### Drive-Time Area

**Tools ▾ → Show ▸ → Area within time limit** and **Area by time rings** (Windows, web and the phone version; on the phone a tap takes the place of the left-click) show the roads you can drive to from a point in a given time.

- Left-click the starting point. For Area within time limit, type one or more numbers of minutes, for example `5, 10, 15` (up to 5 numbers, 120 at most). For Area by time rings, tick 5 to 10 and/or 10 to 15 minutes: only the roads first reached in that time are shaded. The point is moved to the nearest drivable road.
- The roads you can reach are shaded: the shortest time in green, then orange, red, purple and blue. A box lists the miles of road reached in each time.
- It uses the same road network, speeds, one-way rules and penalties as Route, so it is there only when Route is.
- Another left-click makes a new area. Esc, Cancel or another tool ends the tool and removes the area. On the phone, **End** stops the tool and **✕** removes the area.

### Save or Print Map

**Tools ▾ → Save or Print Map…** puts the map on a page of Letter, Legal or Tabloid paper, wide or tall. The title, the
legend, the scale with the north arrow, and the date can each be left off, and a preview shows the page.

- The page shows everything in the map window, with routes, measurements and markups. It is drawn again at 300 dots
  per inch, not copied from the screen. Paper has another shape than the window, so a little more map may show at two sides.
- The legend lists only the layers that are drawn. The scale (`1" =`) is that of the paper: print at actual size (100%).
- **Save As…** writes a PDF or PNG file, and **Print…** opens the browser's own print window. Nothing is uploaded.

### Markups (your own points and lines)

**Tools ▾ → Markups…** opens a small window over the map with the list of markups (A-Z) and **New…** and **Delete** buttons. The window stays open while you work with the map.

- **New…** asks for **Point** or **Line** and the text. Then click the map: a point is one click; a line is a click for each of its points, then a right-click to finish. Esc cancels. The latitude and longitude of the points and the map scale on the screen are saved with it.
- Every markup is drawn on the map in magenta, with its text beside the point or the middle of the line.
- Click a markup in the list to center the map on it at the scale it was made at. You can go back with **&lt;Prev**.
- **Delete** removes the markup picked in the list, after you answer OK (Windows: Yes).

| Version | Where markups are kept |
|---|---|
| Windows | `DrawMap_Markups.txt` in `WORKING_FOLDER`, or in the program's folder if `WORKING_FOLDER` is not set. One markup per line, separated by tabs: POINT or LINE, the text, the scale (meters per pixel), then the points as `lon,lat;lon,lat`. |
| Web | This browser's local storage, one list per data folder, like the bookmarks. |

### Copying a location from Google Maps

Both versions (web and Windows) can take a location back from Google Maps through
**Tools ▾ → Find ▸ → Lat-Lon…**. There are two ways to copy it in Google Maps:

**A point on the map (keeps DrawMap's scale)**

1. Right-click the spot on the Google map.
2. The first line of the menu is its latitude and longitude, for example `43.49260, -70.45340`.
   Click that line: Google copies it ("Copied to clipboard").
3. In DrawMap, open **Tools ▾ → Find ▸ → Lat-Lon…**, click in **Latitude**, press **Ctrl+V** and click
   **Go to**. The map centers on that spot at its current scale.

**The center of Google's view (takes Google's scale)**

1. Click once in the browser's address bar (it selects the whole address) and press **Ctrl+C**.
   The address looks like `https://www.google.com/maps/@43.4926,-70.4534,15z/...`; `15z` is
   Google's zoom level.
2. In DrawMap, open **Tools ▾ → Find ▸ → Lat-Lon…**, click in **Latitude**, press **Ctrl+V** and click
   **Go to**. The map centers on Google's center and takes its scale.

Notes:

- The other way, from DrawMap to Google Maps: **Tools ▾ → Show ▸ → Lat-Lon**, click the spot, then
  paste into Google's search box and press Enter.
- Do not use Google's **Share** button: its short `maps.app.goo.gl` link does not hold the
  location, and DrawMap says so.
- In satellite view the address holds a height instead of a zoom level, so DrawMap moves there
  but keeps its own scale.
- In the Google Maps phone app, touch and hold a spot: its coordinates appear in the search box
  at the top, and a tap on them in the panel below copies them.

### Find a name (LOOKUP_FIELDS)

`LAYERn_LOOKUP_FIELDS=StreetName,LCity` adds an item with its label (for example **Street…**) to the **Tools ▾ → Find ▸** list (Windows, web and the phone version); every layer with this
setting gets its own item. Choose it, type a name, or part of one, and press Enter. Case is ignored and names that start with the text are listed
first. One match zooms straight to it; several open a list showing every field named and the
number of features. Click a row to zoom to it. The features found are highlighted in yellow
until Esc or the next Find. Each index is built from its .DBF file at its first Find.

| Setting | Meaning |
|---|---|
| `LAYERn_LOOKUP_FIELDS` | Fields listed for each match, e.g. `RD1,RD2,TOWN`. |
| `LAYERn_LOOKUP_SEARCH` | Which of them are searched, e.g. `RD1,RD2` (default: the first). With two or more, `MAIN ST & ELM ST` finds where the two roads meet. |
| `LAYERn_LOOKUP_SORT` | Fields the match list is sorted by, e.g. `TOWN` (default: names that start with the text first). |
| `LAYERn_LOOKUP_LABEL` | The menu item's label, e.g. `Intersection` gives **Intersection…** (default: the first field). |
| `LAYERn_LOOKUP_ORDER` | The item's position in the menu, 1 = top (default: the layer number). |

### Find Address (ADDRESS_RANGES)

A line layer with house-number ranges gets an **Address…** item in the **Tools ▾ → Find ▸** list (Windows, web and the phone version):

```
LAYER2_ADDRESS_RANGES=L_ADD_FROM,L_ADD_TO,R_ADD_FROM,R_ADD_TO
LAYER2_ADDRESS_STREET=STREETNAME,SUFFIX
LAYER2_ADDRESS_TOWN=LCITY
LAYER2_ADDRESS_ORDER=3
```

| Setting | Meaning |
|---|---|
| `LAYERn_ADDRESS_RANGES` | The four number fields: left from, left to, right from, right to. Left and right are as seen looking from the line's first point to its last (the usual E911 convention). |
| `LAYERn_ADDRESS_STREET` | The street name fields, joined with spaces (`MAIN` + `ST` = `MAIN ST`). |
| `LAYERn_ADDRESS_TOWN` | The town field (optional). With it, `25 MAIN ST, AUG` finds the town that starts with `AUG`. |
| `LAYERn_ADDRESS_LABEL` | The menu item's label (default: `Address`). |
| `LAYERn_ADDRESS_ORDER` | The item's position in the menu, 1 = top (default: the layer number). |

An exact street name comes before names that only start with or contain the text. When the
number is in no range, the message gives the street's lowest and highest numbers.

### Street suffixes (STREET_SUFFIX_FILE)

```
STREET_SUFFIX_FILE=Street_Suffixes.csv
LAYER2_LOOKUP_FIELDS=StreetName,Suffix,LCity
LAYER2_LOOKUP_SUFFIX=Suffix
```

| Setting | Meaning |
|---|---|
| `STREET_SUFFIX_FILE` | A CSV file whose first row names the columns `SUFFIX` and `VALUE` (for example `ST,STREET`). Find ▸ Address, and the other Find boxes with `LOOKUP_SUFFIX`, get a **List of Suffixes** button: it lists the suffixes, and clicking one puts it at the end of the street (replacing a suffix or full name already there). A full name typed, such as `MAIN STREET`, is searched as `MAIN ST`. The web version looks for the file by name in the opened folder; the Windows version takes a relative path from the configuration file's folder. |
| `LAYERn_LOOKUP_SUFFIX` | A suffix field searched together with the first search field, so `MAIN ST` finds StreetName `MAIN` with Suffix `ST`. It must also be in `LOOKUP_FIELDS`. |

## Files

| File | Purpose |
|---|---|
| `index.html`, `css/app.css` | The page. |
| `js/app.js` | Toolbar, map view, mouse and keyboard, ID, legend, bookmarks, and the first names windows (at the end of the file). |
| `js/worker.js` | Reads the Shape files, draws the map image, finds features for ID and MapTips, and reads DBF records. Runs in a Web Worker. |
| `js/namesworker.js` | Reads the `NAMES_FILE` and works out the figures and the lists (the same rules as `NameIndex.vb` in DrawMapPC2_Names). Runs in its own Web Worker. |
| `js/config.js` | Reads `DrawMap_Names2.cfg`, with the same keys and checks as the Windows program. |
| `js/savemap.js` | Save or Print Map: the paper sizes and the PDF file. |
| `js/areatools.js` | Area by polygon, and reading a latitude and longitude. |
| `js/routing.js`, `js/routeworker.js` | The road network: Route and the two time areas. In their own Web Worker. |
| `js/geo.js` | UTM, Web Mercator and State Plane to Lat/Lon, and geodetic distance. |
| `js/sources.js` | Folder access and remembering the folder between visits. |
| `js/keep.js` | Keeps the published data files in the browser for the next visit. |
| `js/testhooks.js`, `tools/devserver.ps1` | Testing on this computer only (`?testdata`). |
| `tools/make-packed.ps1` | Writes the compact `.shpz` copy of each Shape file in `data/`, which the page downloads instead (about a fifth of the size; points within 6 cm). Without it, or when it was made from another `.shp`, the page reads the `.shp`. |
| `tools/make-names-packed.ps1` | Writes the compact `.namesz` copy of the names file in `data/`, which the page and DrawMapPhone2_Names read instead of the names file (a third of the size, the same figures). Run it after replacing the names file, before `make-manifest.ps1` here and in DrawMapPhone2_Names. |
| `tools/make-manifest.ps1` | Writes `files.json`, the list of the files in `data/`. |
| `tools/set-version.ps1` | Raises the `?v=N` number and writes the date and hour of publishing, before each release. |
