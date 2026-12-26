// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ModelEntry, ParamDescriptor } from '@breatic/shared';

import { CameraPicker } from '@web/spaces/canvas/generate/CameraPicker';
import { ownDirection } from '@web/test-utils/own-direction';

/**
 * Builds an image model with the given camera-cluster params.
 * @param params - The model's param descriptors.
 * @returns A model entry.
 */
function model(params: Record<string, ParamDescriptor>): ModelEntry {
  return {
    name: 'm',
    display_name: 'M',
    modality: 'image',
    mode: 'text-to-image',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 30,
    takes_prompt: true,
    params,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

// focal_length values are NUMBERS in the catalog — the coercion trap under test.
const FULL = model({
  camera: {
    description: '',
    values: ['Canon EOS R5', 'Sony A7'],
    default: 'Canon EOS R5',
  },
  lens: { description: '', values: ['Zeiss', 'Leica'], default: 'Zeiss' },
  focal_length: { description: '', values: [35, 50, 85], default: 50 },
  aperture: { description: '', values: ['f/1.4', 'f/2.8'], default: 'f/2.8' },
});

describe('CameraPicker — the camera panel the params popover opens (#1788, #2254)', () => {
  // Whether the model has a camera is the params popover's call: it draws the
  // row that opens this panel only when the model declares the cluster.

  it('draws four wheels and the master switch', () => {
    render(
      <CameraPicker
        model={FULL}
        value={{ enable_camera: false }}
        onChange={() => {}}
      />,
    );
    // One chevron pair per column — camera / lens / focal / aperture.
    expect(screen.getByLabelText('Camera ▼')).toBeInTheDocument();
    expect(screen.getByLabelText('Lens ▼')).toBeInTheDocument();
    expect(screen.getByLabelText('Focal length ▼')).toBeInTheDocument();
    expect(screen.getByLabelText('Aperture ▼')).toBeInTheDocument();
    expect(screen.getByTestId('generate-camera-toggle')).toBeInTheDocument();
  });

  it('picking a string param (camera body) fires onChange with the next value', () => {
    const onChange = vi.fn();
    render(
      <CameraPicker
        model={FULL}
        value={{ camera: 'Canon EOS R5' }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('Camera ▼'));
    expect(onChange).toHaveBeenCalledWith({ camera: 'Sony A7' });
  });

  it('coerces focal_length back to a NUMBER (guards the validateModelParams silent-reset trap)', () => {
    // The catalog focal_length values are numeric; a string would fail the
    // worker's `spec.values.includes()` check and be silently reset to default.
    const onChange = vi.fn();
    render(
      <CameraPicker
        model={FULL}
        value={{ focal_length: 50 }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('Focal length ▼'));
    expect(onChange).toHaveBeenCalledWith({ focal_length: 85 });
    const arg = onChange.mock.calls[0]![0] as { focal_length: unknown };
    expect(typeof arg.focal_length).toBe('number');
  });

  it('clamps at the first value — the up chevron is disabled at the start', () => {
    render(
      <CameraPicker
        model={FULL}
        value={{ focal_length: 35 }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByLabelText('Focal length ▲')).toBeDisabled();
    expect(screen.getByLabelText('Focal length ▼')).not.toBeDisabled();
  });

  it('sets each focal length on the wheel apart with its unit, cut at its own end (inner#2466)', () => {
    // By itself on an Arabic line, `50 mm` is drawn as `mm 50`. A `<bdi>` inside the cut element would leave it no direction to take.
    const { container } = render(<CameraPicker model={FULL} value={{ focal_length: 50 }} onChange={() => {}} />);
    for (const label of ['35 mm', '50 mm', '85 mm']) {
      expect.soft(ownDirection(container, label)).toEqual({ dir: 'auto', from: label });
      expect.soft(screen.getByText(label)).toHaveClass('truncate');
    }
  });

  it('the master switch fires onChange with enable_camera (opt-in gate, replaces a × close)', () => {
    const onChange = vi.fn();
    render(
      <CameraPicker
        model={FULL}
        value={{ enable_camera: false }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-camera-toggle'));
    expect(onChange).toHaveBeenCalledWith({ enable_camera: true });
  });

  it('throws the master switch only from the switch itself, never from its state word', () => {
    const onChange = vi.fn();
    render(<CameraPicker model={FULL} value={{ enable_camera: false }} onChange={onChange} />);
    fireEvent.click(screen.getByText('Off'));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch', { name: 'Camera' }));
    expect(onChange).toHaveBeenCalledWith({ enable_camera: true });
  });

  it('reflects the on/off state in the header copy', () => {
    const { rerender } = render(
      <CameraPicker
        model={FULL}
        value={{ enable_camera: true }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('On')).toBeInTheDocument();
    rerender(
      <CameraPicker
        model={FULL}
        value={{ enable_camera: false }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('Off')).toBeInTheDocument();
  });
});
