# OctoPrint Pretty G-code Viewer

This plugin adds a 3D G-code visualizer tab in Octoprint. It displays colored lines to give you some idea what the printer is doing and animates progress during printing.

![Screenshot](/extras/images/screen_1.jpg)

## Features

### 3D Visualization
- Interactive 3D G-code visualizer, with a view cube to orient the camera and perspective/orthographic projection
- Paths colored by feature type (perimeters, infill, support, skirt...), tool, color change, speed, temperature, layer time and more
- Built-in feature color presets for popular slicers, or your own custom colors
- Color legend naming what the colors stand for, with the print time and filament each takes, and a picker to switch the color mode
- Layer and segment sliders to scrub through the model
- Belt printers are supported too, with a customizable gantry angle

### Print monitoring
- While printing, the view syncs to the print job with an animated nozzle
- Temperature status bar
- Resizable webcam inset

### Interface & appearance
- Tabbed, maximized and fullscreen views
- Many view options, e.g. dark mode, customizable nozzle marker, mirror reflection on the bed, antialiasing...

### Other plugin integrations
- [Exclude Region](https://plugins.octoprint.org/plugins/excluderegion/) and [Cancel Object](https://plugins.octoprint.org/plugins/cancelobject/): to grey-out or hide the excluded parts of your model
- [Dashboard](https://plugins.octoprint.org/plugins/dashboard/): to show the Dashboard in a resizable inset within the 3D view

## Common Issues

### 3D view sync
PrettyGCode does its best to simulate the nozzle position during a print, but it's only an estimate with no guarantee of accuracy: OctoPrint has no real way of knowing where the print head actually is. Please note also that a short delay behind the printer is expected and unavoidable.

If, however, the sync looks completely off during a print, please [open a bug report](#how-to-report-bugs) and attach the file you were printing.

### Belt printers
Turn on `Belt printer` in the view settings and set your gantry angle.

In your OctoPrint printer profile, set the width to the belt width, the height to the gantry height, and the depth to a large number, e.g. 9999.

### Performance and WebGL
PrettyGCode renders with WebGL via Three.js.

WebGL isn't supported on every browser, and rendering can be slow on older machines, especially with large models.

### Streaming via OBS Studio
OBS can render the 3D view only when GPU acceleration is enabled.

To fix this, please launch OBS with the `--enable-gpu` flag.

### Apple Safari
Some Safari users have reported crashes when the page loads. To fix this, please enable `GPU Process: WebGL` in Safari as shown below and restart the browser.

![Enable WebGL on Safari](https://user-images.githubusercontent.com/133423/134966512-13385218-b57b-45df-b6ba-b600722775bf.png)

## How to report bugs
Found a bug or have an idea to make PrettyGCode better? I'd love to hear it!

Just open a ticket on the [Issues tab](https://github.com/jacopotediosi/OctoPrint-PrettyGCode/issues) on GitHub and I'll take a look.

Thanks for helping out!

## Please consider donating ❤️
Over the past few years I've spent countless hours in front of my laptop making your experience better. Curious about what that looks like? [Read the story of my journey contributing to OctoPrint](https://medium.com/@jacopotediosi/1001-ways-to-contribute-to-open-source-my-journey-with-octoprint-db29faa07f53).

I've submitted hundreds of PRs to the OctoPrint core and to other plugins, and I regularly maintain widely used OctoPrint plugins such as [OctoPrint-Telegram](https://github.com/jacopotediosi/OctoPrint-Telegram) and [OctoPrint-PrettyGCode](https://github.com/jacopotediosi/OctoPrint-PrettyGCode).

All of this is for free, because I enjoy contributing to open source and being socially useful, but I have bills to pay too.

If you like what you see, if you find one of the plugins I've developed handy, if you sometimes catch yourself thinking "wow, this feature is clean", please consider supporting me with a donation.

<a href="https://github.com/sponsors/jacopotediosi"><img src="https://img.shields.io/badge/GitHub%20Sponsors-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
<a href="https://ko-fi.com/jacopotediosi"><img src="https://img.shields.io/badge/Ko--fi-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white" alt="Support on Ko-fi"></a>
<a href="https://paypal.me/jacopotediosi"><img src="https://img.shields.io/badge/PayPal-00457C?style=for-the-badge&logo=paypal&logoColor=white" alt="Donate with PayPal"></a>
