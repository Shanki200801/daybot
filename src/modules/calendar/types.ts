export interface CalEvent {
  id: string;
  source: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  declined: boolean;
  link?: string;
}

export interface Range { start: Date; end: Date }
