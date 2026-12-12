Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { paused: Boolean, loading: Boolean, error: String },
  methods: {
    retry() { this.triggerEvent('retry'); }
  }
});
