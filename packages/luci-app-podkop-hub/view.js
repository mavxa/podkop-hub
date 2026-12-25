'use strict';
'require view';
'require rpc';

return view.extend({
  render: function() {
    window.hubSelector = {
      apply: rpc.declare({object: "podkop-hub",method:"apply",params:["name","ids","revision"],reject:true}),
      confirmApply: rpc.declare({object: "podkop-hub",method:"confirm_apply",params:["token"],reject:true}),
      revertApply: rpc.declare({object: "podkop-hub",method:"revert_apply",params:["token"],reject:true}),
      start: rpc.declare({object: "podkop-hub",method:"select",params:["id","revision"],reject:true}),
      batch: rpc.declare({object: "podkop-hub",method:"test_batch",params:["ids","revision"],reject:true}),
      test: rpc.declare({object: "podkop-hub",method:"test_latency",params:["id","revision"],reject:true}),
      confirm: rpc.declare({object: "podkop-hub",method:"confirm",params:["token"],reject:true}),
      rollback: rpc.declare({object: "podkop-hub",method:"rollback",params:["token"],reject:true})
    };
    const startRefresh = rpc.declare({object:"podkop-hub",method:"start_refresh",params:["name"],reject:true});
    const refreshStatus = rpc.declare({object:"podkop-hub",method:"refresh_status",params:["job"],reject:true});
    window.hubSources = {
      policy: rpc.declare({object:"podkop-hub",method:"set_policy",params:["name","hours","countries","exclude"],reject:true}),
      addKeys: rpc.declare({object: "podkop-hub",method:"add_keys",params:["keys"],reject:true}),
      removeKey: rpc.declare({object: "podkop-hub",method:"remove_key",params:["id"],reject:true}),
      validate: rpc.declare({object: "podkop-hub",method:"validate_nodes",params:["name","ids","revision"],reject:true}),
      list: rpc.declare({object: "podkop-hub", method: "list_sources", reject: true}),
      save: rpc.declare({object: "podkop-hub", method: "save_source", params:["name","url"], reject: true}),
      read: rpc.declare({object: "podkop-hub", method: "read_source", params:["name"], reject: true}),
      refresh: async function(name) {
        const start = await startRefresh(name);
        if (!start.job) return start;
        for (let i=0; i<75; i++) {
          await new Promise(resolve => setTimeout(resolve,1000));
          const status = await refreshStatus(start.job);
          if (status.error || status.result) return status.result || status;
        }
        return {error:"timeout"};
      },
      remove: rpc.declare({object: "podkop-hub", method: "remove_source", params:["name"], reject: true})
    };
    window.podkopPreview = rpc.declare({object: "podkop-hub", method: "preview_source", params: ["url"], reject: true});
    window.podkopRead = rpc.declare({
      object: 'podkop-hub', method: 'list_servers', reject: true
    });
    const mount = E('div', {id: 'podkop-hub'});
    const base = L.resource('podkop-hub') + '/';
    requestAnimationFrame(function() {
      const script = document.createElement('script');
      script.type = 'module';
      script.src = base + 'hub.js?v=11';
      script.onerror = function() { mount.textContent = _('Unable to load Podkop Hub'); };
      mount.appendChild(script);
    });
    return E('div', {}, [E('link', {rel:'stylesheet', href:base+'hub.css?v=11'}), mount]);
  },
  handleSaveApply: null,
  handleSave: null,
  handleReset: null
});
