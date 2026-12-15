import React, { useState } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { ChartLayoutPicker, LAYOUTS } from './ChartLayoutPicker';

/** The picker inside a clipping bar, as in the real top bar (overflow: hidden, 30px tall). */
const Harness: React.FC<{ initial?: string }> = ({ initial = '2v' }) => {
  const [mode, setMode] = useState(initial);
  return (
    <>
      <header className="terminal-header" style={{ overflow: 'hidden', height: 30 }}>
        <ChartLayoutPicker layoutMode={mode} setLayoutMode={setMode} />
      </header>
      <output data-testid="mode">{mode}</output>
    </>
  );
};

const button = () => screen.getByRole('button', { name: 'Chart layout' });
const menu = () => screen.queryByRole('menu', { name: 'Chart layouts' });

describe('ChartLayoutPicker', () => {
  beforeEach(() => cleanup());

  it('opens the list of every layout when the button is clicked', () => {
    render(<Harness />);
    expect(menu()).toBeNull();
    fireEvent.click(button());
    expect(menu()).not.toBeNull();
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    expect(within(menu()!).getAllByRole('menuitemradio')).toHaveLength(LAYOUTS.length);
  });

  it('puts the list outside the top bar, which would clip it', () => {
    render(<Harness />);
    fireEvent.click(button());
    const header = document.querySelector('.terminal-header')!;
    expect(header.contains(menu())).toBe(false);
    expect(menu()!.parentElement).toBe(document.body);
  });

  it('picking a layout switches to it and closes the list', () => {
    render(<Harness />);
    fireEvent.click(button());
    fireEvent.click(screen.getByTitle('Layout 4'));
    expect(screen.getByTestId('mode')).toHaveTextContent('4');
    expect(menu()).toBeNull();
  });

  it('marks the current layout', () => {
    render(<Harness initial="3" />);
    fireEvent.click(button());
    expect(screen.getByTitle('Layout 3')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTitle('Layout 1')).toHaveAttribute('aria-checked', 'false');
  });

  it('closes on a click elsewhere, on Escape, or on the button again', () => {
    render(<Harness />);
    fireEvent.click(button());
    fireEvent.pointerDown(document.body);
    expect(menu()).toBeNull();

    fireEvent.click(button());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menu()).toBeNull();

    fireEvent.click(button());
    fireEvent.click(button());
    expect(menu()).toBeNull();
  });

  it('a click inside the list does not count as a click elsewhere', () => {
    render(<Harness />);
    fireEvent.click(button());
    fireEvent.pointerDown(screen.getByTitle('Layout 1'));
    expect(menu()).not.toBeNull();
  });
});
