import { effectScope, nextTick, ref } from 'vue';
import useFollowFrames from './useFollowFrames';

function harness(late = false) {
  const frame = ref(0);
  const seek = vi.fn((to: number) => { if (!late) frame.value = to; });
  const scope = effectScope();
  const follow = scope.run(() => useFollowFrames(() => frame.value, seek))!;
  follow.start();
  return {
    frame, seek, follow, scope,
  };
}

it('shows each frame until unlocked, and catches up when locked again', async () => {
  const { frame, follow, scope } = harness();
  follow.show(1);
  await nextTick();
  follow.show(2);
  await nextTick();
  expect(frame.value).toBe(2);
  follow.toggle();
  follow.show(3);
  expect(frame.value).toBe(2);
  follow.toggle();
  await nextTick();
  expect(frame.value).toBe(3);
  expect(follow.following.value).toBe(true);
  scope.stop();
});

it('unlocks when the user goes to another frame, even back to one already shown', async () => {
  const { frame, follow, scope } = harness();
  follow.show(1);
  await nextTick();
  follow.show(2);
  await nextTick();
  frame.value = 1;
  await nextTick();
  expect(follow.following.value).toBe(false);
  follow.show(3);
  expect(frame.value).toBe(1);
  scope.stop();
});

it('does not take its own late seeks for the user moving', async () => {
  const { frame, follow, scope } = harness(true);
  follow.show(1);
  follow.show(2);
  frame.value = 1;
  await nextTick();
  expect(follow.following.value).toBe(true);
  frame.value = 2;
  await nextTick();
  expect(follow.following.value).toBe(true);
  scope.stop();
});

it('stays put once stopped, until followed again', async () => {
  const { frame, follow, scope } = harness();
  follow.show(1);
  await nextTick();
  follow.stop();
  follow.show(2);
  expect(frame.value).toBe(1);
  follow.toggle();
  expect(frame.value).toBe(2);
  scope.stop();
});
