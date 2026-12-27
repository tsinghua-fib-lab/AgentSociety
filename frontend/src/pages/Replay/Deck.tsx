import React, { useState } from 'react';
import DeckGL from '@deck.gl/react';
import { FlyToInterpolator, MapView, MapViewState } from '@deck.gl/core';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';
import { TextLayer, IconLayer, ScatterplotLayer } from '@deck.gl/layers';
import { Map as MapGL } from 'react-map-gl/mapbox';
import 'mapbox-gl/dist/mapbox-gl.css';
import { observer } from 'mobx-react-lite';
import { useReplayStore } from './store';

// Set your mapbox access token here
const MAPBOX_ACCESS_TOKEN = 'pk.eyJ1IjoiZmh5ZHJhbGlzayIsImEiOiJja3VzMWc5NXkwb3RnMm5sbnVvd3IydGY0In0.FrwFkYIMpLbU83K9rHSe8w';
const MAP_STYLE = 'mapbox://styles/mapbox/standard';

const Deck = observer((props: {
    style: React.CSSProperties,
}) => {
    const store = useReplayStore();

    const [curZoom, setCurZoom] = useState(10.5);
    const [hovering, setHovering] = useState(false);

    let layers = [];

    const agentList = Array.from(store.agents.values());

    if (curZoom > 10) {
        const iconLayer = new IconLayer({
            id: 'icon',
            data: agentList.map((a) => {
                const profile = a.profile;
                let avatarUrl = '/icon/agent.png';
                try {
                    if (profile !== undefined) {
                        const gender = profile.gender;
                        const age = profile.age;
                        if (gender === 'male' && typeof age === 'number') {
                            if (age < 18) {
                                avatarUrl = '/icon/boy1.png';
                            } else if (age < 65) {
                                avatarUrl = '/icon/boy2.png';
                            } else {
                                avatarUrl = '/icon/boy3.png';
                            }
                        } else if (gender === 'female' && typeof age === 'number') {
                            if (age < 18) {
                                avatarUrl = '/icon/girl1.png';
                            } else if (age < 65) {
                                avatarUrl = '/icon/girl2.png';
                            } else {
                                avatarUrl = '/icon/girl3.png';
                            }
                        }
                    }
                } catch (e) {
                    console.error(e);
                }
                return {
                    id: a.id,
                    coordinate: [a.lng, a.lat],
                    avatarUrl: avatarUrl,
                };
            }),
            pickable: true,
            getIcon: d => ({
                url: d.avatarUrl,
                width: 128,
                height: 128,
                anchorX: 64,
                anchorY: 64,
            }),
            getSize: 30,
            getPosition: d => d.coordinate,
        });
        layers.push(iconLayer);

        const textLayer = new TextLayer({
            id: 'text',
            data: agentList.map((a) => {
                if (a.name === "") {
                    return undefined
                } else {
                    return {
                        id: a.id,
                        position: [a.lng, a.lat],
                        text: a.name,
                    }
                }
            }).filter(d => d !== undefined),
            background: true,
            backgroundPadding: [4, 4, 4, 4],
            characterSet: 'auto',
            fontFamily: 'system-ui',
            getText: d => d.text,
            getPosition: d => d.position,
            getSize: 16,
            getBackgroundColor: [0, 0, 0, 128],
            getColor: [255, 255, 255],
            getAngle: 0,
            getPixelOffset: [0, -24],
            getTextAnchor: 'middle',
            getAlignmentBaseline: 'bottom',
            fontSettings: {
                sdf: true,
                radius: 24,
                fontSize: 128,
            },
            maxWidth: 10,
        });
        layers.push(textLayer);
    } else {
        // use point layer
        const pointLayer = new ScatterplotLayer({
            id: 'point',
            data: agentList.map((a) => {
                return {
                    id: a.id,
                    position: [a.lng, a.lat],
                    radius: 10,
                    // #1677FF
                    color: [22, 119, 255],
                }
            }),
            pickable: true,
            radiusScale: 20,
            radiusMinPixels: 1,
            radiusMaxPixels: 100,
            getPosition: d => d.position,
            getRadius: d => d.radius,
            getFillColor: d => d.color,
        });
        layers.push(pointLayer);
    }

    if (store.heatmapKeyInStatus !== undefined) {
        const heatmapLayer = new HeatmapLayer({
            id: 'heatmap',
            data: agentList.map((a) => {
                return {
                    position: [a.lng, a.lat],
                    weight: a.status[store.heatmapKeyInStatus] ?? 0,
                }
            }),
            getPosition: d => d.position,
            getWeight: d => d.weight,
            threshold: 0.05,
            radiusPixels: 100,
            intensity: 1,
        });
        layers = [heatmapLayer, ...layers];
    }

    const mapCenter = store.mapCenter;

    return <div style={props.style}>
        <DeckGL
            initialViewState={{
                longitude: mapCenter.lng,
                latitude: mapCenter.lat,
                zoom: 10.5,
                pitch: 0,
                bearing: 0,
                transitionDuration: 2000,
                transitionInterpolator: new FlyToInterpolator(),
            } as MapViewState}
            controller
            layers={layers}
            onViewStateChange={({ viewState }) => {
                const zoom = (viewState as unknown as MapViewState).zoom;
                setCurZoom(zoom);
            }}
            onHover={(info) => {
                const { object } = info;
                setHovering(Boolean(object))
            }}
            getCursor={() => hovering ? 'pointer' : 'grab'}
            onClick={({ layer, object }, event) => {
                if (event.leftButton && object && ['icon', 'point', 'text'].includes(layer?.id)) {
                    void store.setClickedAgentID(object.id);
                }
            }}
        >
            {/* @ts-expect-error MapView props differ from deck.gl types */}
            <MapView id="map" width="100%" controller>
                <MapGL mapboxAccessToken={MAPBOX_ACCESS_TOKEN} mapStyle={MAP_STYLE} />
            </MapView>
        </DeckGL>
    </div>;
});

export default Deck;
