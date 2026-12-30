import { nextTick, ref } from 'vue';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import Track from '../../../track';
import BottomBarTrackItemView from './BottomBarTrackItemView.vue';

const providerState = vi.hoisted(() => ({
  assignTrackType: vi.fn(),
  setTrackPairConfidence: vi.fn(),
  setTrackNotes: vi.fn(),
  setTrackAttribute: vi.fn(),
  setTrackFirstFeatureAttribute: vi.fn(),
  updateCheckedId: vi.fn(),
}));

vi.mock('../../../provides', () => ({
  useHandler: () => ({ trackSeek: vi.fn(), removeTrack: vi.fn(), trackEdit: vi.fn() }),
  useReadOnlyMode: () => ref(false),
  useTrackFilters: () => ({
    allTypes: ref(['root', 'leaf']),
    hierarchyIndex: ref(undefined),
    updateCheckedId: providerState.updateCheckedId,
  }),
  useCameraStore: () => ({
    assignTrackType: providerState.assignTrackType,
    setTrackPairConfidence: providerState.setTrackPairConfidence,
    setTrackNotes: providerState.setTrackNotes,
    setTrackAttribute: providerState.setTrackAttribute,
    setTrackFirstFeatureAttribute: providerState.setTrackFirstFeatureAttribute,
  }),
}));

function mountItem(displayPairIndex: number, extra: Record<string, unknown> = {}, attach = false) {
  const track = new Track(1, {
    begin: 0,
    end: 0,
    confidencePairs: [['root', 0.9], ['leaf', 0.7]],
    features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
  });
  Object.preventExtensions(track);
  const wrapper = shallowMount(BottomBarTrackItemView, {
    global: { directives: { mousetrap: {} } },
    ...(attach ? { attachTo: document.body } : {}),
    props: {
      track,
      trackType: displayPairIndex === 1 ? 'leaf' : 'root',
      displayPairIndex,
      itemStyle: {},
      color: displayPairIndex === 1 ? '#leaf' : '#root',
      editing: false,
      inputValue: true,
      toggleKeyframe: vi.fn(),
      toggleInterpolation: vi.fn(),
      toggleAllInterpolation: vi.fn(),
      ...extra,
    },
  });
  return { wrapper, vm: wrapper.vm, props: wrapper.vm.$props };
}

describe('BottomBarTrackItemView hierarchy display', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders and seeds editing from the selected hierarchy pair', () => {
    const { wrapper, vm } = mountItem(1);
    expect(wrapper.find('.track-type-compact').text()).toBe('leaf');
    expect(wrapper.find('.track-confidence-compact').text()).toBe('0.70');
    vm.startEditConfidence(new MouseEvent('click'));
    expect(vm.editConfidenceValue).toBe('0.70');
  });

  it('retains pair-zero type and confidence in flat mode', () => {
    const { wrapper } = mountItem(0);
    expect(wrapper.find('.track-type-compact').text()).toBe('root');
    expect(wrapper.find('.track-confidence-compact').text()).toBe('0.90');
  });

  it('offers frame deletion only on an eligible row and calls its frame action', async () => {
    const removeFrame = vi.fn();
    const { wrapper } = mountItem(0, { removeFrame });
    const findButton = () => wrapper.findComponent('[icon="mdi-vector-square-remove"]');
    expect(findButton().exists()).toBe(false);
    await wrapper.setProps({ canRemoveFrame: true });
    expect(findButton().exists()).toBe(true);
    await findButton().trigger('click');
    expect(removeFrame).toHaveBeenCalledOnce();
    await wrapper.setProps({ merging: true });
    expect(findButton().exists()).toBe(false);
  });

  it('routes type assignment through the logical-track command', () => {
    const { vm, props } = mountItem(1);
    vm.startEditType(new MouseEvent('click'));
    vm.setEditTypeValue('new leaf');
    vm.saveType();

    expect(providerState.assignTrackType).toHaveBeenCalledWith(1, 'new leaf', {
      hierarchyIndex: undefined,
      replaceType: 'leaf',
      confidence: 0.7,
    });
    expect(props.track.confidencePairs).toEqual([['root', 0.9], ['leaf', 0.7]]);
  });

  it('opens the free-text type field empty, so the suggestion list offers every type', async () => {
    const { wrapper, vm } = mountItem(1, {}, true);
    vm.startEditType(new MouseEvent('click'));
    await nextTick();
    await nextTick();
    const input = wrapper.find('input.compact-type-input');
    expect((input.element as HTMLInputElement).value).toBe('');
    expect(input.attributes('placeholder')).toBe('leaf');
    expect(input.attributes('list')).toBe('allTypesOptions');
    expect(document.activeElement).toBe(input.element);

    // Leaving without choosing keeps the current type
    await input.trigger('blur');
    expect(providerState.assignTrackType).not.toHaveBeenCalled();
    expect(wrapper.find('.track-type-compact').text()).toBe('leaf');
    wrapper.unmount();
  });

  it('discards a typed type on Escape, even though closing the field blurs it', async () => {
    const { wrapper, vm } = mountItem(1, {}, true);
    vm.startEditType(new MouseEvent('click'));
    await nextTick();
    const input = wrapper.find('input.compact-type-input');
    await input.setValue('new leaf');
    input.trigger('keydown', { key: 'Escape' });
    input.trigger('blur');
    await nextTick();
    expect(providerState.assignTrackType).not.toHaveBeenCalled();
    expect(wrapper.find('.track-type-compact').text()).toBe('leaf');
    wrapper.unmount();
  });

  it.each([
    ['confidence', '.compact-confidence-input', '0.25'],
    ['notes', '.compact-notes-input', 'reviewed'],
    ['attribute', '.compact-attribute-input', '12'],
  ])('discards an edited %s on Escape, even though closing the field blurs it', async (field, selector, value) => {
    const { wrapper, vm } = mountItem(
      1,
      { columnVisibility: { notes: true, attributeColumns: ['track_length'] } },
      true,
    );
    const click = new MouseEvent('click');
    if (field === 'confidence') vm.startEditConfidence(click);
    else if (field === 'notes') vm.startEditNotes(click);
    else vm.startEditAttribute('track_length', click);
    await nextTick();
    const input = wrapper.find(selector);
    await input.setValue(value);
    input.trigger('keydown', { key: 'Escape' });
    input.trigger('blur');
    await nextTick();
    expect(wrapper.find(selector).exists()).toBe(false);
    expect(providerState.setTrackPairConfidence).not.toHaveBeenCalled();
    expect(providerState.setTrackNotes).not.toHaveBeenCalled();
    expect(providerState.setTrackAttribute).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('keeps the current type selected in the locked-types dropdown', async () => {
    const { wrapper, vm } = mountItem(1, { lockTypes: true });
    vm.startEditType(new MouseEvent('click'));
    await nextTick();
    const select = wrapper.find('select.compact-type-input');
    expect((select.element as HTMLSelectElement).value).toBe('leaf');
    expect(select.findAll('option').map((o) => o.text())).toEqual(['root', 'leaf']);
  });

  it.each(['0.99', '1.00'])('routes confidence %s as a pair update', (value) => {
    const { vm } = mountItem(1);
    vm.startEditConfidence(new MouseEvent('click'));
    vm.setEditConfidenceValue(value);
    vm.saveConfidence();

    expect(providerState.setTrackPairConfidence).toHaveBeenCalledWith(1, 'leaf', Number(value));
  });

  it('routes notes and both attribute scopes through logical-track commands', () => {
    const wrapper = mountItem(1);
    const vm = wrapper.vm as unknown as {
      startEditNotes: (event: MouseEvent) => void;
      setEditNotesValue: (value: string) => void;
      saveNotes: () => void;
      editingAttributeKey: string | null;
      setEditAttributeValue: (value: string) => void;
      saveAttribute: () => void;
    };
    vm.startEditNotes(new MouseEvent('click'));
    vm.setEditNotesValue('reviewed');
    vm.saveNotes();
    vm.editingAttributeKey = 'track_quality';
    vm.setEditAttributeValue('high');
    vm.saveAttribute();
    vm.editingAttributeKey = 'detection_occluded';
    vm.setEditAttributeValue('yes');
    vm.saveAttribute();

    expect(providerState.setTrackNotes).toHaveBeenCalledWith(1, 'reviewed');
    expect(providerState.setTrackAttribute).toHaveBeenCalledWith(1, 'quality', 'high');
    expect(providerState.setTrackFirstFeatureAttribute)
      .toHaveBeenCalledWith(1, 'occluded', 'yes');
  });

  it('shows a checkbox for the track, as the side list does, and a color box when solo', () => {
    const { wrapper } = mountItem(0);
    expect(wrapper.find('.type-color-box-compact').exists()).toBe(false);
    wrapper.findComponent({ name: 'VCheckboxBtn' }).vm.$emit('update:modelValue', false);
    expect(providerState.updateCheckedId).toHaveBeenCalledWith(1, false);

    const solo = mountItem(0, { solo: true });
    expect(solo.wrapper.find('.track-checkbox-compact').exists()).toBe(false);
    expect(solo.wrapper.find('.type-color-box-compact').exists()).toBe(true);
  });

  it('focuses an attribute field when editing starts, so leaving it closes it', async () => {
    const { wrapper, vm } = mountItem(
      0,
      { columnVisibility: { attributeColumns: ['track_length'] } },
      true,
    );
    expect(wrapper.find('.compact-attribute-input').exists()).toBe(false);
    vm.startEditAttribute('track_length', new MouseEvent('click'));
    await nextTick();
    await nextTick();
    const input = wrapper.find('.compact-attribute-input');
    expect(input.classes()).toContain('track-length');
    expect(document.activeElement).toBe(input.element);

    await input.trigger('blur');
    expect(wrapper.find('.compact-attribute-input').exists()).toBe(false);
    wrapper.unmount();
  });
});
