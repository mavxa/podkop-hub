'use strict';
'require view';
'require rpc';

return view.extend({
  render: function() {
    window.podkopPreview = rpc.declare({object: "podkop-hub", method: "preview_source", params: ["url"], reject: true});
    window.podkopRead = rpc.declare({
      object: 'podkop-hub', method: 'list_servers', reject: true
    });
    const mount = E('div', {id: 'podkop-hub'});
    const base = L.resource('podkop-hub') + '/';
    requestAnimationFrame(function() {
      const script = document.createElement('script');
      script.type = 'module';
      script.src = base + 'hub.js';
      script.onerror = function() { mount.textContent = _('Unable to load Podkop Hub'); };
      mount.appendChild(script);
    });
    return E('div', {}, [E('link', {rel:'stylesheet', href:base+'hub.css'}), mount]);
  },
  handleSaveApply: null,
  handleSave: null,
  handleReset: null
});
