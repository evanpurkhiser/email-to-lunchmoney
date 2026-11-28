import {addDays, differenceInMinutes, format, isBefore} from 'date-fns';

export function describeRideWindow(start: Date, end: Date) {
  const arrival = isBefore(end, start) ? addDays(end, 1) : end;
  const departure = format(start, 'HH:mm');
  const duration = differenceInMinutes(arrival, start);

  return `[${departure}, ${duration}m]`;
}
