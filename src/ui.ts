import {
  Accessibility, ArrowLeft, ArrowUpDown, ArrowUpToLine, Bookmark, BookOpen, Bike, BusFront, CarFront, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Coffee, Compass, Copy, CornerUpRight, Download,
  ExternalLink, Footprints, Github, Globe, GripVertical, History, Images, Info, Keyboard, Languages, Layers, Link, ListOrdered, LocateFixed, MapPin, Menu, Minus, Moon, PanelLeftOpen, Phone, Plus,
  RotateCcw, Route, Search, Settings, Share2, Store, TrainFront, TramFront, Trees, Utensils, X, createElement, createIcons,
  BedDouble, Cloud, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Martini, MessageSquareWarning, Pencil, Sun,
  ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, Flag, Merge, Navigation, Undo2, Volume1, Volume2, VolumeX,
  MapPinPlus, Ruler, Tag, ZoomIn, ZoomOut, CirclePlus, CircleUser,
  Building2, Earth, Flame, Fuel, Mountain, PersonStanding, PlugZap, Satellite, Timer, Toilet, TrafficCone, Trash2, Wind,
  ArrowLeftRight, CloudUpload, LogIn, Pentagon, Redo2, Scissors, Spline, Tags, TriangleAlert,
  Banknote, CalendarCheck, Cigarette, CigaretteOff, CircleParking, CreditCard, Package, PawPrint, ShoppingBag, Umbrella, Wifi, WifiOff,
  CableCar, Plane, Ship, TrainFrontTunnel, ArrowDown, Eye, EyeOff, LogOut, Star, User, Landmark, Pill, Ticket, CalendarPlus, Upload,
} from 'lucide';

const Nearby: typeof MapPin = [
  ['circle', { cx: '12', cy: '12', r: '10', 'stroke-dasharray': '3.8 2.5', 'stroke-width': '1.5' }],
  ['path', { d: 'M16.5 10.5c0 3.2-4.5 7.5-4.5 7.5s-4.5-4.3-4.5-7.5a4.5 4.5 0 1 1 9 0Z' }],
  ['circle', { cx: '12', cy: '10.5', r: '1', fill: 'currentColor', stroke: 'none' }],
];
const icons = {
  Accessibility, ArrowLeft, ArrowUpDown, ArrowUpToLine, Bookmark, BookOpen, Bike, BusFront, CarFront, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Coffee, Compass, Copy, CornerUpRight, Download,
  ExternalLink, Footprints, Github, Globe, GripVertical, History, Images, Info, Keyboard, Languages, Layers, Link, ListOrdered, LocateFixed, MapPin, Menu, Minus, Moon, Nearby, PanelLeftOpen, Phone, Plus,
  RotateCcw, Route, Search, Settings, Share2, Store, TrainFront, TramFront, Trees, Utensils, X,
  BedDouble, Cloud, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Martini, MessageSquareWarning, Pencil, Sun,
  ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, Flag, Merge, Navigation, Undo2, Volume1, Volume2, VolumeX,
  MapPinPlus, Ruler, Tag, ZoomIn, ZoomOut, CirclePlus, CircleUser,
  Building2, Earth, Flame, Fuel, Mountain, PersonStanding, PlugZap, Satellite, Timer, Toilet, TrafficCone, Trash2, Wind,
  ArrowLeftRight, CloudUpload, LogIn, Pentagon, Redo2, Scissors, Spline, Tags, TriangleAlert,
  Banknote, CalendarCheck, Cigarette, CigaretteOff, CircleParking, CreditCard, Package, PawPrint, ShoppingBag, Umbrella, Wifi, WifiOff,
  CableCar, Plane, Ship, TrainFrontTunnel, ArrowDown, Eye, EyeOff, LogOut, Star, User, Landmark, Pill, Ticket, CalendarPlus, Upload,
};
const glyphs = new Map(Object.entries(icons).map(([key, glyph]) =>
  [key.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase(), glyph]));

export function initializeIcons() {
  createIcons({ icons });
}
export function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

export function element<T extends keyof HTMLElementTagNameMap>(tag: T, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
export function icon(name: string) {
  return createElement(glyphs.get(name) ?? [], {
    class: 'lucide lucide-' + name, 'data-lucide': name, 'aria-hidden': 'true',
  });
}
export function action(text: string, glyph: string, click: () => void, className = '') {
  const button = element('button', className);
  button.type = 'button';
  button.append(icon(glyph), document.createTextNode(text));
  button.addEventListener('click', click);
  return button;
}

export function websiteUrl(value?: string) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { return; }
}

export function externalLink(label: string, href: string) {
  const link = element('a', '', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

export function setControlLabel(control: HTMLElement, label: string, tooltip = label) {
  control.setAttribute('aria-label', label);
  control.dataset.tooltip = tooltip;
}

export function iconAction(glyph: string, label: string, click: () => void, className = '', tooltip = label) {
  const button = action('', glyph, click, className);
  setControlLabel(button, label, tooltip);
  return button;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
