// Official Widget API only: no extraction, caching, DSP, or direct media URLs.
// The visible widget retains SoundCloud attribution, links and reporting controls.
(() => {
  globalThis.TuneToxConnections.createPlayer = function (container, controls, announce) {
    let widget = null, generation = 0, duration = 0;
    const { play, pause, seek, volume, time } = controls;
    function enabled(ready) { play.disabled = pause.disabled = seek.disabled = volume.disabled = !ready; }
    const clock = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    function position(ms) { seek.value = duration ? ms / duration : 0; time.textContent = clock(ms) + ' / ' + clock(duration); }
    enabled(false);
    play.onclick = () => widget?.play(); pause.onclick = () => widget?.pause();
    seek.oninput = () => { if (widget && duration) widget.seekTo(seek.valueAsNumber * duration); };
    volume.oninput = () => widget?.setVolume(volume.valueAsNumber * 100);
    return {
      clear() { generation++; widget?.pause(); widget = null; container.replaceChildren(); enabled(false); duration = 0; position(0); },
      load(song) {
        const current = ++generation; widget?.pause(); enabled(false); duration = 0; position(0);
        const frame = document.createElement('iframe'); frame.title = 'SoundCloud player for ' + song.title;
        frame.allow = 'autoplay'; frame.height = '166';
        frame.src = 'https://w.soundcloud.com/player/?' + new URLSearchParams({ url: song.url, auto_play: 'false', show_user: 'true', show_artwork: 'true', visual: 'false' });
        container.replaceChildren(frame);
        if (!globalThis.SC?.Widget) { widget = null; announce('Use the SoundCloud player controls. Additional controls could not load.'); return; }
        widget = SC.Widget(frame); const active = widget;
        active.bind(SC.Widget.Events.READY, () => {
          if (current !== generation) return;
          active.getDuration(value => { if (current === generation) { duration = value; position(0); enabled(true); } });
          active.setVolume(volume.valueAsNumber * 100);
        });
        active.bind(SC.Widget.Events.PLAY_PROGRESS, value => { if (current === generation) position(value.currentPosition); });
        active.bind(SC.Widget.Events.FINISH, () => { if (current === generation) position(duration); });
        active.bind(SC.Widget.Events.ERROR, () => { if (current === generation) { enabled(false); announce('SoundCloud cannot play this track here. Open its SoundCloud link for availability.'); } });
      }
    };
  };
})();
